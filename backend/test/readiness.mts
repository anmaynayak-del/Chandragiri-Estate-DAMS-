import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { Duplex } from 'node:stream';
import bcrypt from 'bcryptjs';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import { estateReport } from '../src/services/reportService.ts';
import { attendanceVersion } from '../src/db/estate.ts';
import { rateAt } from '../src/services/wages.ts';
process.env.FIRESTORE_PROJECT_ID = 'demo-readiness';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'readiness-test-secret-isolated-not-for-production-123';
process.env.GEMINI_API_KEY = 'test-key';
const restore = installFirestoreDouble();
const originalFetch = globalThis.fetch;
let aiPrompt = '';
globalThis.fetch = async (input, options) => {
  if (String(input).startsWith('https://generativelanguage.googleapis.com/')) {
    aiPrompt = JSON.parse(String(options?.body)).contents[0].parts[0].text;
    return Response.json({ candidates: [{ content: { parts: [{ text: 'Scoped answer' }] } }] });
  }
  return originalFetch(input, options);
};
const server = http.createServer(app);
const call = async (path: string, method = 'GET', body?: unknown, token?: string) => {
      const chunks: Buffer[] = [];
      const payload = body === undefined ? '' : JSON.stringify(body);
      const raw = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`API request did not finish: ${method} ${path}`)), 5000);
        const socket = new Duplex({
          read() {},
          write(chunk, _encoding, callback) {
            chunks.push(Buffer.from(chunk));
            const text = Buffer.concat(chunks).toString();
            const split = text.indexOf('\r\n\r\n');
            if (split !== -1) {
              const size = Number(/content-length: (\d+)/i.exec(text.slice(0, split))?.[1]);
              if (Number.isFinite(size) && Buffer.byteLength(text.slice(split + 4)) >= size) {
                clearTimeout(timeout);
                resolve(text);
                socket.destroy();
              }
            }
            callback();
          },
        });
        server.emit('connection', socket);
        const request = `${method} /api${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Connection: close\r\n\r\n${payload}`;
        socket.push(request);
      });
      return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as Record<string, any> };
};
try {
  const now = Date.now();
  const password_hash = await bcrypt.hash('Readiness-password-123', 12);
  for (const account of [
    { id: 'admin', username: 'review-admin', role: 'admin', permissions: null },
    { id: 'staff', username: 'review-staff', role: 'user', permissions: JSON.stringify({ farm_ids: ['farm-a'] }) },
    { id: 'unassigned', username: 'review-unassigned', role: 'user', permissions: JSON.stringify({ farm_ids: [] }) },
  ]) await db.user.create({ data: { ...account, password_hash, created_at: now, updated_at: now } });
  const login = async (username: string) => (await call('/auth/login', 'POST', { username, password: 'Readiness-password-123' })).data.token as string;
  const admin = await login('review-admin'), staff = await login('review-staff'), none = await login('review-unassigned');
  for (const [id, name] of [['farm-a', 'Assigned Farm'], ['farm-b', 'Private Farm']]) await db.farm.create({ data: { id, name, created_at: now, updated_at: now } });
  for (const data of [
    { id: 'daily', name: 'Daily', daily_wage: 300, paid_amount: 100, loan_amount: 20 },
    { id: 'hourly', name: 'Hourly', role: 'JCB', employment_type: 'hourly', hourly_rate: 100 },
  ]) await db.worker.create({ data: { ...data, created_at: now, updated_at: now } });
  await db.saveAttendance('2026-11-24', 'farm-a', [['daily', '1'], ['hourly', 'H:2']], 'setup');
  await db.saveAttendance('2026-11-24', 'farm-b', [['daily', '1']], 'setup');
  await db.payment.create({ data: { worker_id: 'daily', amount: 100, type: 'wage', date: '2026-11-24', created_at: now } });
  for (const [path, method, body] of [
    ['/workers/daily', 'DELETE', undefined], ['/farms/farm-a', 'DELETE', undefined],
    ['/workers', 'POST', { name: 'Unauthorized' }], ['/farms', 'POST', { name: 'Unauthorized' }],
  ] as const) assert.equal((await call(path, method, body, staff)).status, 403, path);
  assert.equal((await call('/workers', 'GET', undefined, staff)).data.workers.find((w: any) => w.id === 'daily').paid_amount, 100);
  // Every regular account can edit worker details/rates/balances, including accounts
  // with assigned farms and no worker-creation grant. Backups remain admin-only.
  for (const [path, method, body] of [['/backup', 'GET', undefined], ['/backup', 'PUT', { url: 'https://docs.google.com/spreadsheets/d/test/edit' }], ['/backup/sync', 'POST', {}]] as const) {
    assert.equal((await call(path, method, body, staff)).status, 403);
    assert.equal((await call(path, method, body, none)).status, 403);
  }
  assert.equal((await call('/backup', 'GET', undefined, admin)).status, 200);
  assert.equal((await call('/workers/daily', 'PUT', { name: 'Anonymous' })).status, 401);
  await db.worker.create({ data: { id: 'legacy-editable', name: 'Older worker without timestamp' } });
  const legacyEdit = await call('/workers/legacy-editable', 'PUT', { name: 'Updated older worker', expected_updated_at: 0 }, staff);
  assert.equal(legacyEdit.status, 200, JSON.stringify(legacyEdit.data));
  assert(legacyEdit.data.worker.updated_at > 0);
  assert.equal((await call('/workers/legacy-editable', 'PUT', { name: 'Stale older edit', expected_updated_at: 0 }, staff)).status, 409);
  await db.worker.create({ data: { id: 'editable', name: 'Editable', role: 'Field Worker', daily_wage: 425, overtime_charge: 80, loan_amount: 10, paid_amount: 20, created_at: now, updated_at: now } });
  await db.saveAttendance('2026-11-24', 'farm-a', [['editable', '1']], 'setup');
  await db.payment.create({ data: { worker_id: 'editable', amount: 20, type: 'wage', date: '2026-11-24', created_at: now } });
  const editing = (await db.worker.findUnique({ where: { id: 'editable' } }))!;
  const update = (body: object, token = staff) => call('/workers/editable', 'PUT', body, token);
  const versioned = (body: object) => update({ ...body, expected_updated_at: editing.updated_at });
  assert.equal((await update({ name: 'Missing version' })).status, 428);
  assert.equal((await versioned({ loan_amount: -1 })).status, 400);
  assert.equal((await versioned({ paid_amount: 'not a number' })).status, 400);
  assert.equal((await versioned({ gender: 'invalid' })).status, 400);
  assert.equal((await versioned({ phone: {} })).status, 400);
  assert.equal((await versioned({ name: 'Must not apply', wage_history: '[]' })).status, 400);
  assert.equal((await versioned({ archived: false })).status, 403);
  assert.equal((await versioned({ daily_wage: 450 })).status, 400);
  const edited = await versioned({ name: 'Updated worker', gender: 'female', phone: '9876543210', daily_wage: 450, overtime_charge: 100, role: 'Supervisor', loan_amount: 25.5, paid_amount: 40.25, effective_from: '2026-11-25' });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.worker.loan_amount, 25.5); assert.equal(edited.data.worker.paid_amount, 40.25);
  assert.equal(edited.data.worker.gender, 'female'); assert.equal(edited.data.worker.phone, '9876543210');
  assert.equal(rateAt(edited.data.worker, '2026-11-24').daily_wage, 425);
  assert.equal(rateAt(edited.data.worker, '2026-11-25').daily_wage, 450);
  assert.equal((await versioned({ name: 'Stale overwrite', loan_amount: 0 })).status, 409);
  assert.equal((await db.worker.findUnique({ where: { id: 'editable' } }))!.name, 'Updated worker');
  assert.equal((await db.payment.findMany({ where: { worker_id: 'editable' } })).length, 1);
  assert.equal((await db.attendanceRecord.findMany({ where: { worker_id: 'editable' } })).length, 1);
  const changes = await db.workerChange.findMany({ where: { worker_id: 'editable' } });
  assert(changes.some((change) => change.kind === 'WAGE_CHANGE' && change.username === 'review-staff'));
  assert(changes.some((change) => String(change.description).includes('paid balance: INR 20 to INR 40.25')));
  const switched = await update({ employment_type: 'hourly', hourly_rate: 200, role: 'JCB', effective_from: '2026-11-25', expected_updated_at: edited.data.worker.updated_at }, none);
  assert.equal(switched.status, 200, JSON.stringify(switched.data));
  assert.equal(rateAt(switched.data.worker, '2026-11-24').employment_type, 'daily');
  assert.equal(rateAt(switched.data.worker, '2026-11-25').employment_type, 'hourly');
  const simultaneous = await Promise.all([
    update({ name: 'First edit', expected_updated_at: switched.data.worker.updated_at }),
    update({ name: 'Second edit', expected_updated_at: switched.data.worker.updated_at }, none),
  ]);
  assert.deepEqual(simultaneous.map((result) => result.status).sort(), [200, 409]);
  await db.archiveWorker('editable', 'review-admin');
  const archived = (await db.worker.findUnique({ where: { id: 'editable' } }))!;
  assert.equal((await update({ name: 'Archived edit', expected_updated_at: archived.updated_at })).status, 400);
  assert.equal((await update({ archived: false, expected_updated_at: archived.updated_at })).status, 403);
  // Remove isolated fixture records so the original report-total assertions stay exact.
  await db.attendanceRecord.deleteMany({ where: { worker_id: 'editable' } });
  assert.equal((await call('/farms', 'GET', undefined, staff)).data.farms.length, 1);
  assert.equal((await call('/attendance?farm_id=farm-b', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/attendance', 'GET', undefined, staff)).data.records.length, 2);
  const dashboard = (await call('/snapshot?view=dashboard', 'GET', undefined, staff)).data;
  assert.equal(dashboard.farms.length, 1); assert.equal(dashboard.financialAccess, false);
  assert.equal(dashboard.attendanceRecords.every((r: any) => r.farm_id === 'farm-a'), true);
  for (const path of ['/payments', '/snapshot?view=payments', '/workers/changes']) assert.equal((await call(path, 'GET', undefined, staff)).status, 403, path);
  assert.equal((await call('/reports?farms=farm-b', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/reports', 'GET', undefined, none)).status, 403);
  const scopedReport = await call('/reports?start=2026-11-24&end=2026-11-24', 'GET', undefined, staff);
  assert.equal(scopedReport.status, 200, JSON.stringify(scopedReport.data));
  assert.equal(JSON.stringify(scopedReport.data).includes('Private Farm'), false);
  assert.equal(scopedReport.data.sheets.some((s: any) => s.name === 'Payments'), false);
  const scopedSummary = await call('/ai', 'POST', { prompt: 'Summarize my assigned estate' }, staff);
  assert.equal(scopedSummary.status, 200, JSON.stringify(scopedSummary.data));
  assert.match(scopedSummary.data.reply, /Permitted farms/);
  assert.doesNotMatch(scopedSummary.data.reply, /Private Farm|loan balance|pending wages/i);
  assert.equal(aiPrompt, '', 'Scoped estate data should stay outside the model prompt');
  const latest = () => call('/attendance?date=2026-11-24&farm_id=farm-a', 'GET', undefined, staff);
  const readA = (await latest()).data.versions, readB = { ...readA };
  const save = (records: object, expected: object) => call('/attendance', 'POST', { date: '2026-11-24', farm_id: 'farm-a', records, expected }, staff);
  assert.equal((await call('/attendance', 'POST', { date: '2026-11-24', farm_id: 'farm-a', records: { daily: '0' } }, staff)).status, 428);
  const firstSave = await save({ daily: '0.5' }, { daily: readA.daily }); assert.equal(firstSave.status, 200);
  const stale = await save({ daily: '0' }, { daily: readB.daily }); assert.equal(stale.status, 409);
  assert.equal((await latest()).data.attendance['2026-11-24']['farm-a'].daily, '0.5');
  assert.equal((await save({ daily: '1' }, { daily: firstSave.data.versions.daily })).status, 200);
  assert.equal((await save({ hourly: 'H:3' }, { hourly: readA.hourly })).status, 200); // Disjoint records do not conflict.
  const preDelete = (await latest()).data.versions.daily;
  await call('/attendance?date=2026-11-24&farm_id=farm-a', 'DELETE', undefined, admin);
  assert.equal((await save({ daily: '1' }, { daily: preDelete })).status, 409);
  const recreate = await save({ daily: '1', hourly: 'H:2' }, { daily: null, hourly: null }); assert.equal(recreate.status, 200);
  assert.equal(recreate.data.versions.daily, (await latest()).data.versions.daily);
  const shared = (await latest()).data.versions.daily;
  const concurrent = await Promise.all([save({ daily: '0.5' }, { daily: shared }), save({ daily: '1' }, { daily: shared })]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [200, 409]);
  const beforeBatch = (await latest()).data.versions;
  assert.equal((await save({ daily: '0.5' }, { daily: beforeBatch.daily })).status, 200);
  assert.equal((await save({ hourly: 'H:7', daily: '0' }, { hourly: beforeBatch.hourly, daily: beforeBatch.daily })).status, 409);
  assert.equal((await latest()).data.attendance['2026-11-24']['farm-a'].hourly, 'H:2');
  assert.equal((await save({ daily: '1' }, { daily: (await latest()).data.versions.daily })).status, 200);
  const aiDraft = await call('/ai', 'POST', { prompt: 'Daily half day, Assigned Farm, 2026-11-24' }, staff);
  assert.equal(aiDraft.data.mode, 'confirm', JSON.stringify(aiDraft.data));
  assert.equal((await save({ daily: '0' }, { daily: (await latest()).data.versions.daily })).status, 200);
  assert.equal((await save({ daily: '1' }, { daily: (await latest()).data.versions.daily })).status, 200);
  assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: aiDraft.data.pendingToken }, staff)).status, 409);
  const workerBefore = await db.worker.findUnique({ where: { id: 'daily' } });
  assert.equal((await call('/workers/daily', 'DELETE', undefined, admin)).status, 200);
  assert.equal((await call('/workers', 'GET', undefined, admin)).data.workers.some((w: any) => w.id === 'daily'), false);
  assert.equal((await call('/workers?include_archived=true', 'GET', undefined, admin)).data.workers.find((w: any) => w.id === 'daily').is_active, false);
  assert.equal((await db.attendanceRecord.findMany({ where: { worker_id: 'daily' } })).length, 2);
  assert.equal((await db.payment.findMany({ where: { worker_id: 'daily' } })).length, 1);
  assert.equal((await db.worker.findUnique({ where: { id: 'daily' } }))!.paid_amount, workerBefore!.paid_amount);
  assert.equal((await save({ daily: '0' }, { daily: (await latest()).data.versions.daily })).status, 400);
  assert.equal((await call('/workers/daily', 'PUT', { archived: false }, admin)).status, 200);
  assert.equal((await call('/farms/farm-a', 'DELETE', undefined, admin)).status, 200);
  assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, staff)).data.farms.length, 0);
  assert.equal((await db.attendanceRecord.findMany({ where: { farm_id: 'farm-a' } })).length, 2);
  const report = await estateReport({ start: '2026-11-24', end: '2026-11-24', farms: ['farm-a'] });
  const wages = report.sheets.find((s: any) => s.name === 'MW-26')!;
  const footer = wages.rows.find((r: any) => r[1] === 'Total')!;
  assert.equal((footer[wages.rows[0].indexOf('Total Days')] as any).value, 1);
  assert.equal((footer[wages.rows[0].indexOf('Total Hours')] as any).value, 2);
  assert.equal((footer[wages.rows[0].indexOf('Total Earned')] as any).value, 500);
  assert.equal((await call('/farms/farm-a', 'PUT', { archived: false }, admin)).status, 200);
  assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, staff)).data.farms.length, 1);
  const freshRecord = (await db.attendanceRecord.findMany({ where: { worker_id: 'daily', farm_id: 'farm-a' } }))[0];
  assert.equal(typeof attendanceVersion(freshRecord), 'string');

  const paymentDraft = { worker_id: 'daily', amount: 25.5, type: 'wage', date: '2026-11-25', request_id: randomUUID() };
  const beforePayment = (await db.worker.findUnique({ where: { id: 'daily' } }))!;
  const pay = (body: object = paymentDraft, token = staff) => call('/payments', 'POST', body, token);
  assert.equal((await call('/payments', 'POST', paymentDraft)).status, 401);
  assert.equal((await pay({ ...paymentDraft, worker_id: 'editable' })).status, 404, 'Archived workers are excluded from staff payments');
  const recorded = await pay();
  assert.equal(recorded.status, 201, JSON.stringify(recorded.data));
  assert.equal(recorded.data.payment.recorded_by, 'review-staff');
  const replay = await pay();
  assert.equal(replay.status, 200);
  assert.equal(replay.data.payment.id, recorded.data.payment.id);
  assert.equal((await pay({ ...paymentDraft, type: 'advance_loan', amount: 10, request_id: randomUUID() })).status, 201);
  assert.equal((await pay({ ...paymentDraft, type: 'settlement', amount: 6, request_id: randomUUID() })).status, 201);
  const paidWorker = (await call('/workers', 'GET', undefined, staff)).data.workers.find((w: any) => w.id === 'daily');
  assert.equal(paidWorker.paid_amount, beforePayment.paid_amount + 25.5);
  assert.equal(paidWorker.loan_amount, beforePayment.loan_amount + 4);
  assert.equal((await call('/workers/daily', 'PUT', { paid_amount: 0, expected_updated_at: beforePayment.updated_at }, staff)).status, 409);
  const paymentAudits = await db.auditLog.findMany({ where: { action_type: 'PAYMENT_RECORD' } });
  assert.equal(paymentAudits.filter((log) => log.user_id === 'staff').length, 3);
  assert.equal((await call('/payments?worker_id=daily', 'GET', undefined, staff)).status, 403);
  assert.equal((await call('/payments?worker_id=daily', 'GET', undefined, admin)).data.payments.length, 4);
  assert.equal((await call('/payments/all', 'DELETE', undefined, staff)).status, 403);
  assert.equal((await call('/payments?start_date=2026-11-25&end_date=2026-11-25', 'DELETE', undefined, staff)).status, 403);
  console.log('PASS: regular-user worker details/wages/work type/balance edits, version conflicts and preserved history; administrator-only Google Sheets backup/archive; scoped reads/AI/exports; stale/delete/recreate/disjoint attendance saves; archive/restore preserving attendance, payments and balances; separate day/hour export totals.');
  console.log('PASS: assigned-farm staff wage payment, advance and repayment; updated balances, retry deduplication, audit entries and restricted payment history/deletion.');
} finally { server.close(); globalThis.fetch = originalFetch; restore(); }
