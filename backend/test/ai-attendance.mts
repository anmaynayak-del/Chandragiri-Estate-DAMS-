import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import bcrypt from 'bcryptjs';
import { app } from '../src/app.ts';
import { db, attendanceVersion } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import { estateReport } from '../src/services/reportService.ts';

process.env.FIRESTORE_PROJECT_ID = 'demo-ai-attendance';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-guided-attendance-test-secret-not-production';
process.env.GEMINI_API_KEY = ''; process.env.GEMINI_API_KEYS = '';
const restore = installFirestoreDouble();
const firestoreFetch = globalThis.fetch;
let failAuditCommit = false;
globalThis.fetch = async (input, options) => {
  if (failAuditCommit && String(input).endsWith(':commit')) {
    const body = JSON.parse(String(options?.body || '{}'));
    if (body.writes?.some((write: any) => write.update?.name?.includes('/auditLogs/') && write.update?.fields?.action_type?.stringValue === 'AI_ATTENDANCE_CHANGE')) {
      return Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'Simulated audit write failure' } }, { status: 400 });
    }
  }
  return firestoreFetch(input, options);
};
const server = http.createServer(app);
async function call(path: string, method = 'GET', body?: unknown, token?: string) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => reject(new Error(`Request timed out: ${method} ${path}`)), 8000);
    const socket = new Duplex({ read() {}, write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      const result = Buffer.concat(chunks).toString(), split = result.indexOf('\r\n\r\n');
      if (split >= 0) {
        const size = Number(/content-length: (\d+)/i.exec(result.slice(0, split))?.[1]);
        if (Number.isFinite(size) && Buffer.byteLength(result.slice(split + 4)) >= size) { clearTimeout(timeout); resolve(result); socket.destroy(); }
      }
      done();
    } });
    server.emit('connection', socket);
    socket.push(`${method} /api${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Connection: close\r\n\r\n${payload}`);
  });
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) as any };
}
try {
  const now = Date.now(), password_hash = await bcrypt.hash('Guided-attendance-password-12', 12);
  for (const [id, permissions] of [['staff', { farm_ids: ['farm'] }], ['other', { farm_ids: ['farm'] }], ['disabled', { farm_ids: ['farm'], record_attendance: false }]] as const) {
    await db.user.create({ data: { id, username: id, role: 'user', password_hash, permissions: JSON.stringify(permissions), created_at: now, updated_at: now } });
  }
  const login = async (username: string) => (await call('/auth/login', 'POST', { username, password: 'Guided-attendance-password-12' })).data.token;
  const staff = await login('staff'), other = await login('other'), disabled = await login('disabled');
  for (const id of ['farm', 'private']) await db.farm.create({ data: { id, name: id === 'farm' ? 'North Farm' : 'Private Farm', created_at: now, updated_at: now } });
  for (const worker of [{ id: 'asha', name: 'Asha', daily_wage: 500 }, { id: 'ravi', name: 'Ravi', daily_wage: 250 }, { id: 'hourly', name: 'Hourly worker', employment_type: 'hourly', hourly_rate: 100 }, { id: 'inactive', name: 'Inactive', is_active: false }]) {
    await db.worker.create({ data: { ...worker, created_at: now, updated_at: now } });
  }
  const date = '2026-11-30';
  await db.saveAttendance(date, 'farm', [['asha', '0']], 'setup');
  const records = () => db.attendanceRecord.findMany({ where: { date, farm_id: 'farm' } });
  const versions = async () => Object.fromEntries((await records()).map((record) => [record.worker_id, attendanceVersion(record)]));
  const auditCount = async () => (await db.auditLog.findMany({ where: { action_type: 'AI_ATTENDANCE_CHANGE' } })).length;
  const draft = async (selection: object, expected?: object, token = staff, farm_id = 'farm') => call('/ai/attendance/preview', 'POST', { date, farm_id, records: selection, expected: expected ?? Object.fromEntries(Object.keys(selection).map((id) => [id, null])) }, token);
  const confirm = (pendingToken: string, prompt = 'yes', token = staff) => call('/ai', 'POST', { prompt, pendingToken }, token);
  assert.equal((await call('/ai/status', 'GET', undefined, staff)).data.available, false, 'The picker must work without Gemini keys');
  assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, staff)).data.farms.length, 1);
  assert.equal((await draft({ asha: '1' }, await versions(), staff, 'private')).status, 403);
  assert.equal((await draft({ asha: '1' }, await versions(), disabled)).status, 403);
  assert.equal((await call('/ai/attendance/preview', 'POST', { date, farm_id: 'farm', records: { asha: '1' } }, staff)).status, 428);
  for (const selection of [{ hourly: '1' }, { asha: 'H:1' }, { hourly: 'H:25' }, { hourly: 'H:-1' }, { hourly: true }, { inactive: '1' }, { missing: '1' }]) assert.equal((await draft(selection, { ...await versions(), hourly: null, inactive: null, missing: null })).status, 400);
  assert.equal((await draft(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [String(i), '1'])))).status, 400);
  assert.equal((await draft({ asha: '1' })).status, 409, 'Review must reject an outdated screen');
  assert.equal((await draft({ asha: '0' }, await versions())).status, 400, 'Unchanged selections must not create audit noise');
  const body = { asha: '1', ravi: '0.5', hourly: 'H:2.5' };
  const initial = await draft(body, { ...await versions(), ravi: null, hourly: null });
  assert.equal(initial.status, 200, JSON.stringify(initial.data));
  assert.equal(initial.data.attendancePreview.entries.length, 3); assert.equal(initial.data.attendancePreview.entries[0].before, '0');
  assert.equal((await records()).length, 1); assert.equal(await auditCount(), 0);
  assert.equal((await confirm(initial.data.pendingToken, 'cancel')).status, 200);
  assert.equal((await records()).length, 1); assert.equal(await auditCount(), 0);
  assert.equal((await confirm(initial.data.pendingToken, 'yes', other)).status, 400, 'Another account cannot confirm a draft');
  assert.equal((await confirm(initial.data.pendingToken + 'tampered')).status, 400);
  failAuditCommit = true;
  assert.equal((await confirm(initial.data.pendingToken)).status, 503);
  failAuditCommit = false;
  assert.equal((await records()).length, 1); assert.equal((await records())[0].status, '0');
  assert.equal(await auditCount(), 0); assert.equal((await db.workerChange.findMany({ where: { kind: 'AI_ATTENDANCE_CHANGE' } })).length, 0, 'Audit failure must roll back attendance and change history');
  const saved = await confirm(initial.data.pendingToken);
  assert.equal(saved.status, 200, JSON.stringify(saved.data)); assert.equal(saved.data.changed, true);
  assert.deepEqual(Object.fromEntries((await records()).map((record) => [record.worker_id, record.status])), body);
  assert((await records()).every((record) => record.recorded_by === 'staff'));
  assert.equal(await auditCount(), 1);
  const audits = await db.auditLog.findMany({ where: { action_type: 'AI_ATTENDANCE_CHANGE' } });
  assert.match(audits[0].action_description, /^Changes done in AI:/); assert.equal(JSON.parse(audits[0].details!).source, 'AI');
  assert.equal((await db.workerChange.findMany({ where: { kind: 'AI_ATTENDANCE_CHANGE' } })).length, 3);
  assert.equal((await confirm(initial.data.pendingToken)).status, 409); assert.equal(await auditCount(), 1, 'A retry must not save or audit twice');
  const stale = await draft({ asha: '0.5', ravi: '1' }, await versions()); assert.equal(stale.status, 200);
  await db.saveAttendance(date, 'farm', [['asha', 'OT']], 'other', await versions());
  assert.equal((await confirm(stale.data.pendingToken)).status, 409);
  assert.equal((await records()).find((record) => record.worker_id === 'ravi')!.status, '0.5', 'A conflicting multi-worker batch must not partially save');
  const fresh = await draft({ asha: '0.5' }, await versions()); assert.equal(fresh.status, 200);
  const concurrent = await Promise.all([confirm(fresh.data.pendingToken), confirm(fresh.data.pendingToken)]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [200, 409]); assert.equal(await auditCount(), 2);
  const textDraft = await call('/ai', 'POST', { prompt: 'Asha full day, North Farm, 30-11-2026' }, staff);
  assert.equal(textDraft.data.mode, 'confirm'); assert.match(textDraft.data.reply, /30-11-2026/); assert.equal((await confirm(textDraft.data.pendingToken)).status, 200);
  const report = await estateReport({ start: date, end: date, farms: ['farm'], excludePayments: true });
  const trail = report.sheets.find((sheet) => sheet.name === 'Attendance Changes')!;
  assert(trail); assert(trail.rows.slice(1).every((row) => row[5] === 'AI' && row[6] === 'staff' && String(row[8]).startsWith('Changes done in AI:')));
  assert(!JSON.stringify(report).includes('Private Farm'));
  const beforeRevoke = await draft({ asha: '0' }, await versions());
  await db.user.update({ where: { id: 'staff' }, data: { permissions: JSON.stringify({ farm_ids: [] }), updated_at: now + 1000 } });
  assert.equal((await confirm(beforeRevoke.data.pendingToken)).status, 401);
  assert.equal((await confirm(beforeRevoke.data.pendingToken, 'yes', await login('staff'))).status, 400);
  console.log('PASS: farm/worker picker API, no-write previews/cancel, daily/hourly validation, no Gemini dependency, owner binding, atomic Firestore/audit/history saves, audit-failure rollback, stale/concurrent/repeated confirmation safety, scoped export provenance and revoked access.');
} finally { server.close(); globalThis.fetch = firestoreFetch; restore(); }
