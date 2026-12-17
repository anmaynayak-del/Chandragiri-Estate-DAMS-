import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { estateContext } from '../src/services/aiContext.ts';
import { isAttendanceCommand } from '../src/services/attendanceChat.ts';
import { hashPassword } from '../src/services/passwordService.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import type { AuthenticatedUser } from '../src/middleware/auth.ts';

process.env.FIRESTORE_PROJECT_ID = 'demo-ai-lookup-regression';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-lookup-test-secret-not-production';
process.env.GEMINI_API_KEY = 'isolated-model-key'; process.env.GEMINI_API_KEYS = '';
const restore = installFirestoreDouble(), firestoreFetch = globalThis.fetch;
let failChatReads = false, modelCalls = 0;
globalThis.fetch = async (input, options = {}) => {
  const body = JSON.parse(String(options.body || '{}'));
  if (String(input).includes('generativelanguage.googleapis.com')) {
    modelCalls++;
    return Response.json({ candidates: [{ content: { parts: [{ text: 'Verified read-only context.' }] } }] });
  }
  if (failChatReads && ['chatTurns', 'chatArchives'].includes(body.structuredQuery?.from?.[0]?.collectionId)) throw new Error('Chat archive unavailable');
  return firestoreFetch(input, options);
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
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) };
}
try {
  const now = Date.now(), password = 'Lookup-password-123', password_hash = await hashPassword(password);
  const row = await db.user.create({ data: { id: 'staff', username: 'staff', role: 'user', password_hash, created_at: now, updated_at: now } });
  const user = { ...row, permissions: {} } as AuthenticatedUser;
  await db.farm.create({ data: { id: 'mund', name: 'Mund Tot', created_at: now, updated_at: now } });
  for (const worker of [
    { id: 'manju', name: 'Manju', daily_wage: 500, paid_amount: 75, loan_amount: 200,
      wage_history: JSON.stringify([{ effective_from: '2026-01-01', daily_wage: 425, hourly_rate: 0, overtime_charge: 100, employment_type: 'daily', role: 'Worker', recorded_at: now, changed_by: 'admin' }, { effective_from: '2026-12-02', daily_wage: 500, hourly_rate: 0, overtime_charge: 100, employment_type: 'daily', role: 'Worker', recorded_at: now, changed_by: 'admin' }]) },
    { id: 'hourly', name: 'Hourly', employment_type: 'hourly', hourly_rate: 100, paid_amount: 50 },
    { id: 'overpaid', name: 'Overpaid', daily_wage: 300, paid_amount: 1000 },
    { id: 'archived', name: 'Archived', daily_wage: 100 },
  ]) await db.worker.create({ data: { ...worker, created_at: now, updated_at: now } });
  await db.saveAttendance('2026-12-01', 'mund', [['manju', '1'], ['hourly', 'H:2'], ['overpaid', '1'], ['archived', '1']], 'setup');
  await db.worker.patch([await db.worker.findUniqueOrThrow({ where: { id: 'archived' } })], { archived_at: now });
  const before = JSON.stringify(await Promise.all([db.worker.findMany(), db.attendanceRecord.findMany(), db.payment.findMany()]));
  for (const actor of [user, { ...user, role: 'admin' }]) {
    const context = await estateContext('Read-only check: What is the total pending wage payout and how many workers have a pending wage balance? Do not make any changes.', actor);
    assert.equal((context.data!.totals as any).pending_wages, 600);
    assert.equal((context.data!.totals as any).workers_with_pending_wages, 3);
    const selected = await estateContext('Read only: What is the total pending wage payout, and what is the pending wage balance for "Manju"? Do not change records.', actor);
    assert.equal((selected.data!.selected_worker as any).pending_wages, 350);
    assert.equal((selected.data!.selected_worker as any).loan, 200);
    assert.equal((selected.data!.totals as any).pending_wages, 600);
    const single = await estateContext('Pending wages for worker "Manju"', actor);
    assert.equal((single.data!.totals as any).pending_wages, 350);
  }
  assert((await estateContext('Total pending wages', { ...user, permissions: { farm_ids: ['mund'] } })).clarification?.includes('unavailable'));
  assert((await estateContext('Pending wages for "Missing"', user)).clarification?.includes('uniquely'));
  const loan = await estateContext('Outstanding loan balance for "Manju"', user);
  assert.equal(loan.data!.loan_balance, 200, 'Loan questions must remain separate from wage payouts');
  const lookup = 'Read only: Show recorded attendance at "Mund Tot" on 2026-12-01. Do not edit or save anything.';
  for (const prompt of [lookup, 'Show recorded attendance at "Mund Tot" on 2026-12-01. Do not edit or save anything.', 'Was Manju present on 2026-12-01?', 'Do not delete attendance', "Don't mark Manju absent on 2026-12-01"]) assert.equal(isAttendanceCommand(prompt), false, prompt);
  for (const prompt of ['Mark Manju present at Mund Tot on 2026-12-01', 'Manju full day, Mund Tot, 2026-12-01', 'Delete attendance at Mund Tot on 2026-12-01']) assert.equal(isAttendanceCommand(prompt), true, prompt);
  const attendance = await estateContext(lookup, user);
  assert.equal((attendance.data!.totals as any).attendance_records, 4);
  assert.equal(attendance.data!.attendance_requested, true);
  assert.equal((await estateContext('Attendance at "Missing Farm" on 2026-12-01', user)).data, undefined);
  const token = (await call('/auth/login', 'POST', { username: 'staff', password })).data.token;
  assert(token);
  const lookedUp = await call('/ai', 'POST', { prompt: lookup }, token);
  assert.equal(lookedUp.status, 200);
  assert.match(lookedUp.data.reply, /Attendance records: 4/);
  const ranked = await call('/ai', 'POST', { prompt: 'Show the top two workers with pending wages' }, token);
  assert.equal(ranked.status, 200);
  assert.deepEqual(ranked.data.reply.split('\n').filter((line: string) => line.includes(' · INR ')), ['Manju · INR 350', 'Hourly · INR 150']);
  assert.equal(ranked.data.pendingToken, undefined);
  const multiple = await call('/ai', 'POST', { prompt: 'Show attendance for worker "Manju" and Overpaid on 2026-12-01' }, token);
  assert.equal(multiple.status, 200);
  assert.match(multiple.data.reply, /one worker or farm/);
  assert.equal(multiple.data.pendingToken, undefined);
  const combined = await call('/ai', 'POST', { prompt: 'Show earned wages and wage payments for "Manju" on 2026-12-01' }, token);
  assert.equal(combined.status, 200);
  assert.match(combined.data.reply, /^01-12-2026.*Manju[\s\S]*Recorded earnings: INR 425\.[\s\S]*Recorded wage payments: INR 0\./);
  assert.doesNotMatch(combined.data.reply, /Recorded loan (?:advances|repayments)|Overpaid/);
  assert.equal(modelCalls, 0, 'Read-only estate facts must bypass the model');
  failChatReads = true;
  for (const query of ['', '?start=2026-12-01&end=2026-12-02', '?farms=mund', '?start=2026-12-01&end=2026-12-02&farms=mund']) {
    const report = await call('/reports' + query, 'GET', undefined, token);
    assert.equal(report.status, 200, JSON.stringify(report.data));
    assert(report.data.sheets.some((sheet: any) => sheet.name.startsWith('ATT-')));
    assert(!report.data.sheets.some((sheet: any) => sheet.name === 'Chat History'));
  }
  assert.equal((await call('/reports?allChats=true', 'GET', undefined, token)).status, 403);
  assert.equal(before, JSON.stringify(await Promise.all([db.worker.findMany(), db.attendanceRecord.findMany(), db.payment.findMany()])), 'Lookup and export checks must not change business records');
  console.log('PASS: current pending wages, historical rates, hourly earnings, overpayments, archived workers, access restrictions, read-only attendance routing, and staff exports independent of chat archives.');
} finally { globalThis.fetch = firestoreFetch; restore(); server.close(); }
