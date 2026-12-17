import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import { archiveChatHistory, beginChat, completeChat, chatExport, readChat, recentChats } from '../src/services/chatHistory.ts';
import { reportBytes } from '../../frontend/src/lib/estateExport.ts';
import { createRequire } from 'node:module';

process.env.FIRESTORE_PROJECT_ID = 'demo-chat-history';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-chat-test-secret-not-production';
process.env.GEMINI_API_KEY = 'isolated-test-key'; process.env.GEMINI_API_KEYS = '';
process.env.FIRESTORE_SERVICE_ACCOUNT = JSON.stringify({ client_email: 'test@example.invalid', private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const restore = installFirestoreDouble(), firestoreFetch = globalThis.fetch;
const books = new Map<string, Map<string, string[][]>>();
let sheetsDown = false, loseAppendReply = false, modelCalls = 0, appendCalls = 0, failAiAudit = false;
const queryLimits: { collection: string; limit?: number }[] = [];
let measuring = false, measuredReads = 0, measuredWrites = 0;
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'test-token', expires_in: 3600 });
  const body = JSON.parse(String(options.body || '{}'));
  if (url.hostname === 'generativelanguage.googleapis.com') { modelCalls++; return Response.json({ candidates: [{ content: { parts: [{ text: 'Isolated assistant reply.' }] } }] }); }
  if (url.hostname !== 'sheets.googleapis.com') {
    if (body.structuredQuery) queryLimits.push({ collection: body.structuredQuery.from[0].collectionId, limit: body.structuredQuery.limit });
    if (failAiAudit && url.pathname.endsWith(':commit') && body.writes?.some((write: any) => write.update?.fields?.action_type?.stringValue === 'AI_ATTENDANCE_CHANGE')) return Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'Simulated audit failure' } }, { status: 400 });
    const response = await firestoreFetch(input, options);
    if (measuring) {
      if (url.pathname.endsWith(':batchGet')) measuredReads += body.documents.length;
      if (url.pathname.endsWith(':runQuery')) { const data = await response.clone().json() as any[]; measuredReads += Math.max(1, data.filter((row) => row.document).length); }
      if (url.pathname.endsWith(':runAggregationQuery')) measuredReads++;
      if (url.pathname.endsWith(':commit')) measuredWrites += (body.writes || []).filter((write: any) => write.update).length;
    }
    return response;
  }
  if (sheetsDown) return Response.json({ error: { message: 'Simulated quota exhaustion' } }, { status: 429 });
  const sheet = url.pathname.split('/')[3].replace(/:batchUpdate$/, '');
  if (!books.has(sheet)) books.set(sheet, new Map());
  const tabs = books.get(sheet)!;
  if (url.pathname.endsWith(':batchUpdate')) { for (const request of body.requests || []) if (request.addSheet) tabs.set(request.addSheet.properties.title, []); return Response.json({ replies: [] }); }
  const values = (address: string) => {
    const match = /^'([^']+)'!([A-I])(\d*)[:]?([A-I])?(\d*)$/.exec(address)!;
    assert(match, `Unexpected range ${address}`);
    const rows = tabs.get(match[1]);
    if (!rows) throw new Error('Missing sheet');
    const first = match[3] ? Number(match[3]) - 1 : 0, last = match[5] ? Number(match[5]) : rows.length;
    const left = match[2].charCodeAt(0) - 65, right = (match[4] || match[2]).charCodeAt(0) - 64;
    return rows.slice(first, last).map((row) => row.slice(left, right));
  };
  if (url.pathname.endsWith('/values:batchGet')) return Response.json({ valueRanges: url.searchParams.getAll('ranges').map((address) => ({ range: address, values: values(address) })) });
  if (url.pathname.includes('/values/')) {
    const address = decodeURIComponent(url.pathname.split('/values/')[1]).replace(/:append$/, '');
    const tab = /^'([^']+)'/.exec(address)![1];
    if (url.pathname.endsWith(':append')) {
      tabs.set(tab, [...tabs.get(tab) || [], ...body.values]); appendCalls++;
      if (loseAppendReply) { loseAppendReply = false; throw new Error('Simulated lost append response'); }
      return Response.json({ updates: { updatedRows: body.values.length } });
    }
    if (options.method === 'PUT') { tabs.set(tab, body.values); return Response.json({ updatedRows: body.values.length }); }
    return Response.json({ values: values(address) });
  }
  return Response.json({ sheets: [...tabs.keys()].map((title, sheetId) => ({ properties: { title, sheetId, gridProperties: { rowCount: tabs.get(title)!.length, columnCount: 9 } } })) });
};
const server = http.createServer(app);
async function call(path: string, method = 'GET', body?: unknown, token?: string) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [], timeout = setTimeout(() => reject(new Error(`Timed out: ${path}`)), 8000);
    const socket = new Duplex({ read() {}, write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk)); const result = Buffer.concat(chunks).toString(), split = result.indexOf('\r\n\r\n');
      if (split >= 0) { const size = Number(/content-length: (\d+)/i.exec(result.slice(0, split))?.[1]); if (Number.isFinite(size) && Buffer.byteLength(result.slice(split + 4)) >= size) { clearTimeout(timeout); resolve(result); socket.destroy(); } }
      done();
    } });
    server.emit('connection', socket);
    socket.push(`${method} /api${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Connection: close\r\n\r\n${payload}`);
  });
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as any };
}
try {
  const now = Date.now(), password_hash = await bcrypt.hash('History-test-password-12', 12);
  for (const id of ['staff', 'other', 'admin']) await db.user.create({ data: { id, username: id, role: id === 'admin' ? 'admin' : 'user', password_hash, permissions: JSON.stringify({ farm_ids: ['farm'] }), created_at: now, updated_at: now } });
  await db.farm.create({ data: { id: 'farm', name: 'North Farm', created_at: now, updated_at: now } });
  await db.worker.create({ data: { id: 'asha', name: 'Asha', created_at: now, updated_at: now } });
  const login = async (username: string) => (await call('/auth/login', 'POST', { username, password: 'History-test-password-12' })).data.token;
  const staff = await login('staff'), other = await login('other'), admin = await login('admin');
  const conversationId = randomUUID(), requestId = randomUUID(), message = { conversationId, requestId, prompt: 'Tell me about the estate' };
  assert.equal((await call('/ai/chats')).status, 401);
  assert.equal((await call('/ai', 'POST', { ...message, requestId: 'invalid' }, staff)).status, 400);
  assert.equal((await call('/ai', 'POST', message, staff)).status, 200);
  const replay = await call('/ai', 'POST', message, staff);
  assert.equal(replay.status, 200); assert.equal(modelCalls, 0, 'The estate overview and a stable replay must bypass Gemini');
  assert.equal((await readChat('staff', conversationId)).messages.length, 2);
  assert.equal((await call(`/ai/chats/${conversationId}`, 'GET', undefined, other)).status, 404);
  assert.equal((await call('/ai', 'POST', { ...message, requestId: randomUUID() }, other)).status, 404);
  assert.equal((await call('/ai', 'POST', { ...message, prompt: 'Different prompt' }, staff)).status, 409);
  assert.equal((await call('/ai/chats', 'GET', undefined, other)).data.conversations.length, 0);
  const thread = await db.chatThread.findUniqueOrThrow({ where: { id: conversationId } });
  await db.chatThread.patch([thread], { turn_count: 50 });
  assert.equal((await call('/ai', 'POST', { ...message, requestId: randomUUID() }, staff)).status, 409);
  await db.chatThread.patch([thread], { turn_count: 1 });

  const attendanceThread = randomUUID();
  const draft = await call('/ai/attendance/preview', 'POST', { conversationId: attendanceThread, requestId: randomUUID(), date: '2026-11-30', farm_id: 'farm', records: { asha: '1' }, expected: { asha: null } }, staff);
  assert.equal(draft.status, 200, JSON.stringify(draft.data));
  assert.equal((await db.attendanceRecord.findMany()).length, 0);
  assert(!JSON.stringify(await readChat('staff', attendanceThread)).includes(draft.data.pendingToken), 'Saved history must not contain confirmation capabilities');
  const confirm = { conversationId: attendanceThread, requestId: randomUUID(), prompt: 'yes', pendingToken: draft.data.pendingToken };
  failAiAudit = true;
  assert.equal((await call('/ai', 'POST', confirm, staff)).status, 503);
  failAiAudit = false;
  assert.equal((await db.attendanceRecord.findMany()).length, 0, 'A failed audit must also roll back attendance and its saved success reply');
  confirm.requestId = randomUUID();
  const saved = await call('/ai', 'POST', confirm, staff);
  assert.equal(saved.status, 200, JSON.stringify(saved.data)); assert.equal(saved.data.changed, true);
  assert.equal((await call('/ai', 'POST', confirm, staff)).data.changed, true, 'A lost confirmation reply must be safely replayable');
  assert.equal((await db.auditLog.findMany({ where: { action_type: 'AI_ATTENDANCE_CHANGE' } })).length, 1);
  assert.equal((await readChat('staff', attendanceThread)).messages.filter((message) => message.content.startsWith('Saved ')).length, 1);

  for (let i = 0; i < 12; i++) {
    const context = await beginChat({ conversationId: randomUUID(), requestId: randomUUID() }, 'staff', 'staff', `Chat ${i}`);
    await completeChat(context, { reply: `Reply ${i}` });
  }
  const privateContext = await beginChat({ conversationId: randomUUID(), requestId: randomUUID() }, 'other', 'other', 'PRIVATE OTHER USER');
  await completeChat(privateContext, { reply: 'PRIVATE REPLY' });
  const before = (await db.chatThread.findMany({ where: { owner_id: 'staff' } })).length;
  assert.equal((await recentChats('staff')).length, 10);
  sheetsDown = true;
  await assert.rejects(archiveChatHistory('book-one'), /429/);
  assert.equal((await db.chatThread.findMany({ where: { owner_id: 'staff' } })).length, before, 'Backup failure must retain old conversations');
  sheetsDown = false; loseAppendReply = true;
  await assert.rejects(archiveChatHistory('book-one'), /lost append response/);
  const appendedBeforeRetry = appendCalls;
  await archiveChatHistory('book-one');
  assert.equal(appendCalls, appendedBeforeRetry, 'Retry after a lost Google reply must not append duplicates');
  assert.equal((await db.chatThread.findMany({ where: { owner_id: 'staff' } })).length, 10);
  assert((await db.chatTurn.findMany()).every((turn) => turn.archive_state === 'verified'));
  const own = await chatExport('staff'), everyone = await chatExport(undefined);
  assert.equal(own.rows.length, 33); assert.equal(everyone.rows.length, 35);
  assert(!JSON.stringify(own).includes('PRIVATE OTHER USER'));
  assert(JSON.stringify(everyone).includes('PRIVATE OTHER USER'));
  assert.equal((await call('/ai/chats/export?allUsers=true', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/reports?allChats=true', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/ai/chats/export?start=01-01-2000&end=01-01-2000', 'GET', undefined, admin)).status, 200);
  assert.equal((await call('/ai/chats/export?start=invalid', 'GET', undefined, admin)).status, 400);
  assert.equal((await call('/ai/chats/export', 'GET', undefined, staff)).status, 403);
  const staffReport = await call('/reports', 'GET', undefined, staff);
  assert.equal(staffReport.status, 200); assert(!staffReport.data.sheets.some((sheet: any) => sheet.name === 'Chat History'), 'Staff reports must not bypass chat download restrictions'); assert(!JSON.stringify(staffReport.data).includes('PRIVATE OTHER USER'));
  assert.equal((await call('/reports?masters=true', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/reports?masters=true&start=2026-11-30', 'GET', undefined, admin)).status, 403);
  const adminReport = await call('/reports?allChats=true&audit=true&masters=true', 'GET', undefined, admin);
  assert.equal(adminReport.status, 200); assert(JSON.stringify(adminReport.data).includes('PRIVATE OTHER USER'));
  assert(adminReport.data.sheets.some((sheet: any) => sheet.name === 'Audit Logs'));
  for (const name of ['Workers', 'Farms', 'Attendance Records', 'Payment Records', 'Worker Change History']) assert(adminReport.data.sheets.some((sheet: any) => sheet.name === name));
  assert(!JSON.stringify(adminReport.data).includes(password_hash));
  const XLSX = createRequire(new URL('../../frontend/package.json', import.meta.url))('@e965/xlsx');
  const workbook = XLSX.read(reportBytes(adminReport.data), { type: 'array' });
  assert(workbook.SheetNames.includes('Chat History')); assert(JSON.stringify(workbook.Sheets['Chat History']).includes('PRIVATE OTHER USER'));
  assert.equal((await chatExport('staff', '2000-01-01', '2000-01-01')).rows.length, 1);
  const old = await beginChat({ conversationId: randomUUID(), requestId: randomUUID() }, 'staff', 'staff', 'New destination');
  await completeChat(old, { reply: 'After destination change' });
  await archiveChatHistory('book-two');
  assert.equal((await chatExport('staff')).rows.length, 35, 'Changing backup destinations must preserve access to prior archives');
  const firstBook = books.get('book-one')!, tab = [...firstBook.keys()][0], rows = firstBook.get(tab)!;
  const missing = rows.splice(1, 1)[0];
  await assert.rejects(chatExport('staff'), /missing|changed/);
  assert.equal((await call('/ai/chats/export?allUsers=true', 'GET', undefined, admin)).status, 503, 'An incomplete archive must not silently produce a partial export');
  rows.splice(1, 0, missing);
  const row = rows[1], original = row[6]; row[6] = 'tampered';
  await assert.rejects(chatExport('staff'), /verification/);
  row[6] = original;
  const interruption = await beginChat({ conversationId: randomUUID(), requestId: randomUUID() }, 'other', 'other', 'Interrupted request');
  const interrupted = await db.chatTurn.findUniqueOrThrow({ where: { id: interruption!.id } });
  await db.chatTurn.patch([interrupted], { created_at: now - 600_000 });
  await archiveChatHistory('book-two');
  assert.equal((await db.chatTurn.findUniqueOrThrow({ where: { id: interruption!.id } })).status, 'complete');
  for (let i = 0; i < 100; i++) await db.attendanceRecord.create({ data: { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), farm_id: 'farm', worker_id: 'asha', status: '1', created_at: now, updated_at: now } });
  for (let i = 0; i < 55; i++) await db.worker.create({ data: { id: `sample-worker-${i}`, name: `Sample worker ${i}`, created_at: now, updated_at: now } });
  for (let i = 0; i < 25; i++) await db.farm.create({ data: { id: `sample-farm-${i}`, name: `Sample farm ${i}`, created_at: now, updated_at: now } });
  for (let i = 0; i < 30; i++) await db.payment.create({ data: { worker_id: 'asha', date: '2026-11-30', type: 'wage', amount: 1, created_at: now, updated_at: now } });
  queryLimits.length = 0;
  measuring = true;
  const overview = await call('/ai', 'POST', { conversationId: randomUUID(), requestId: randomUUID(), prompt: 'Summarize the estate' }, admin);
  assert.equal(overview.status, 200);
  measuring = false;
  assert(measuredReads <= 20, 'Estate overview must use counts rather than loading estate records');
  console.log(`QUOTA SAMPLE (isolated, estate overview): ${measuredReads} document reads and ${measuredWrites} writes for one new-chat question, before scheduled archiving and other app activity.`);
  assert(!queryLimits.some(query => ['farms', 'workers', 'attendance', 'payments'].includes(query.collection)), 'Overview must not download estate collections');
  assert.match(overview.data.reply, /Workers: 56\. Attendance records: 101\./);
  assert.equal(modelCalls, 0);
  const factThread = randomUUID();
  const ask = (prompt: string) => call('/ai', 'POST', { conversationId: factThread, requestId: randomUUID(), prompt }, admin);
  assert.match((await ask('Attendance for "Asha" at farm "North Farm" on 2026-11-30')).data.reply, /Asha/);
  assert.match((await ask('What about 29-11-2026?')).data.reply, /29-11-2026.*Asha.*North Farm/);
  assert.equal((await call('/ai/chats/' + factThread, 'GET', undefined, staff)).status, 404);
  queryLimits.length = 0;
  await archiveChatHistory('book-two');
  assert(!queryLimits.some((query) => query.collection === 'chatThreads'), 'An idle archive job must not reread every user’s ten retained conversations');
  const longContext = await beginChat({ conversationId: randomUUID(), requestId: randomUUID() }, 'other', 'other', 'Long response');
  const longReply = { reply: 'x'.repeat(40_000) }; await completeChat(longContext, longReply);
  assert(longReply.reply.length <= 30_000); assert.equal((await readChat('other', longContext!.threadId)).messages.at(-1)!.content, longReply.reply);
  console.log('PASS: per-user chat privacy, latest-ten retention, size cap, stable request replay, atomic AI attendance/history/audit, verified monthly archive, quota failure preservation, lost-append deduplication, archive integrity/manifests, destination changes, date-scoped and admin-all Excel exports, interrupted-request recovery.');
} finally { globalThis.fetch = firestoreFetch; restore(); }
