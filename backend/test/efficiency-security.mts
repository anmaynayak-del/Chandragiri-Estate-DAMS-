import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import bcrypt from 'bcryptjs';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import { estateContext } from '../src/services/aiContext.ts';
import { hashPassword, verifyPassword, needsPasswordUpgrade } from '../src/services/passwordService.ts';
import type { AuthenticatedUser } from '../src/middleware/auth.ts';
process.env.FIRESTORE_PROJECT_ID = 'demo-efficiency-security';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-efficiency-security-test-secret-not-production';
const restore = installFirestoreDouble(), firestoreFetch = globalThis.fetch;
let failAction = '', reads = 0;
const queries: any[] = [];
globalThis.fetch = async (input, options = {}) => {
  const body = JSON.parse(String(options.body || '{}'));
  if (body.structuredQuery) { queries.push(body.structuredQuery); reads++; }
  if (body.documents) reads += body.documents.length;
  if (body.structuredAggregationQuery) reads++;
  if (failAction && String(input).endsWith(':commit') && body.writes?.some((w: any) => w.update?.fields?.action_type?.stringValue === failAction)) {
    return Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'Simulated audit failure' } }, { status: 400 });
  }
  return firestoreFetch(input, options);
};
const server = http.createServer(app);
async function call(path: string, method = 'GET', body?: unknown, token?: string) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const chunks: Buffer[] = [];
  const raw = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Request timed out: ${method} ${path}`)), 5000);
    const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString();
      const split = text.indexOf('\r\n\r\n');
      const size = Number(/content-length: (\d+)/i.exec(text.slice(0, split))?.[1]);
      if (split !== -1 && Number.isFinite(size) && Buffer.byteLength(text.slice(split + 4)) >= size) {
        clearTimeout(timeout); resolve(text); socket.destroy();
      }
      callback();
    } });
    server.emit('connection', socket);
    socket.push(`${method} /api${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Connection: close\r\n\r\n${payload}`);
  });
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), headers: raw.slice(0, raw.indexOf('\r\n\r\n')), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)) };
}
try {
  const now = Date.now();
  const password = 'Efficiency-password-123';
  const password_hash = await hashPassword(password);
  const adminRow = await db.user.create({ data: { id: 'admin', username: 'admin', role: 'admin', password_hash, updated_at: now, created_at: now } });
  await db.user.create({ data: { id: 'target', username: 'target', role: 'user', password_hash, updated_at: now, created_at: now } });
  const token = (await call('/auth/login', 'POST', { username: 'admin', password })).data.token;
  assert(token);
  const admin = { ...adminRow, permissions: {} } as AuthenticatedUser;
  const staff = { ...admin, id: 'staff', role: 'user', permissions: { farm_ids: ['assigned'] } };
  await db.farm.create({ data: { id: 'private', name: 'Private', created_at: now, updated_at: now } });
  await db.farm.create({ data: { id: 'assigned', name: 'General', created_at: now, updated_at: now } });
  await db.worker.create({ data: { id: 'asha', name: 'Asha', daily_wage: 300, overtime_charge: 80, created_at: now, updated_at: now } });
  await db.worker.create({ data: { id: 'hourly', name: 'Hourly', employment_type: 'hourly', hourly_rate: 100, created_at: now, updated_at: now } });
  // Unrelated records must never crowd an assigned farm out of a limited query.
  for (let i = 0; i < 210; i++) await db.attendanceRecord.create({ data: { id: `private-${i}`, date: '2026-11-24', farm_id: 'private', worker_id: `private-worker-${i}`, status: '1', created_at: now, updated_at: now } });
  await db.saveAttendance('2026-11-24', 'assigned', [['asha', 'OT'], ['hourly', 'H:2']], 'setup');
  await db.payment.create({ data: { id: 'payment', worker_id: 'asha', date: '2026-11-24', type: 'wage', amount: 25, created_at: now } });
  reads = 0;
  assert((await estateContext('Explain photosynthesis', admin)).general);
  assert.equal(reads, 0, 'General questions must not read estate data');
  reads = 0;
  const overview = await estateContext('Summarize the estate', admin);
  assert.equal(reads, 4);
  assert.equal((overview.data!.counts as any).attendance_records, 212);
  queries.length = 0;
  const scoped = await estateContext('Attendance and earnings on 2026-11-24', staff);
  const totals = scoped.data!.totals as any;
  assert.equal(scoped.data!.complete, true);
  assert.equal(totals.attendance_records, 2); assert.equal(totals.days_worked, 1); assert.equal(totals.hours_worked, 2); assert.equal(totals.earned, 580);
  assert.equal(JSON.stringify(scoped).includes('Private'), false);
  const attendanceQuery = queries.find(q => q.from[0].collectionId === 'attendance');
  assert(JSON.stringify(attendanceQuery.where).includes('farm_id'));
  assert(JSON.stringify(attendanceQuery.where).includes('2026-11-24'));
  assert.equal(queries.some(q => q.from[0].collectionId === 'payments'), false);
  assert((await estateContext('Attendance on 2026-11-24', admin)).clarification?.includes('200-record'));
  const named = await estateContext('How much did Asha earn at farm "General" on 2026-11-24?', admin);
  assert.equal((named.data!.totals as any).earned, 380);
  assert.equal((named.data!.totals as any).attendance_records, 1);
  const natural = await estateContext('How much Asha earned at farm "General" on 2026-11-24?', admin);
  assert.equal((natural.data!.totals as any).earned, 380);
  const followup = await estateContext('What about worker "Hourly" on 2026-11-24?', admin, JSON.stringify([{ selection: { intent: 'attendance', worker: 'Asha', farm: 'General', range: { start: '2026-11-24', end: '2026-11-24' } }, assistant: 'Earlier response' }]));
  assert.equal((followup.data!.totals as any).hours_worked, 2);
  assert.equal((followup.data!.totals as any).earned, 200);
  assert((await estateContext('Payments at farm "General" on 2026-11-24', admin)).clarification?.includes('not allocated'));
  const unknown = await estateContext('Attendance for "Missing" on 2026-11-24', admin);
  assert(unknown.clarification?.includes('uniquely'));
  assert((await estateContext('Attendance on 2026-02-30', admin)).clarification);
  const annual = await estateContext('Attendance at farm "General" from 2026-01-01 to 2026-12-31', admin);
  assert.equal((annual.data!.totals as any).attendance_records, 2);
  assert((await estateContext('Attendance', admin)).clarification?.includes('Which date'));
  assert((await estateContext('Payments on 2026-11-24', staff)).clarification?.includes('unavailable'));
  assert((await estateContext('Attendance on 2026-11-24', { ...staff, permissions: { farm_ids: [] } })).clarification?.includes('no assigned farms'));
  const paid = await estateContext('Payments for "Asha" on 2026-11-24', admin);
  assert.equal((paid.data!.totals as any).wage_payments, 25);
  assert.equal(paid.data!.attendance_requested, false);
  const prefix = 'a'.repeat(72);
  const longHash = await hashPassword(prefix + 'first');
  assert(await verifyPassword(prefix + 'first', longHash));
  assert.equal(await verifyPassword(prefix + 'second', longHash), false);
  const unicode = 'ಕ'.repeat(30) + 'end';
  const unicodeHash = await hashPassword(unicode);
  assert(await verifyPassword(unicode, unicodeHash));
  assert.equal(await verifyPassword('ಕ'.repeat(30) + 'different', unicodeHash), false);
  const legacyHash = await bcrypt.hash(password, 4);
  assert(await verifyPassword(password, legacyHash)); assert(needsPasswordUpgrade(legacyHash)); assert.equal(needsPasswordUpgrade(password_hash), false);
  assert.equal((await call('/users/target', 'PUT', { password: 'x' }, token)).status, 400);
  assert.equal((await call('/auth/password', 'POST', { current_password: password, new_password: 'x' }, token)).status, 400);

  await db.user.create({ data: { id: 'farm-editor', username: 'farm-editor', role: 'user', password_hash, permissions: JSON.stringify({ farm_ids: ['assigned'] }), updated_at: now, created_at: now } });
  const editor = (await call('/auth/login', 'POST', { username: 'farm-editor', password })).data.token;
  assert.equal((await call('/farms/assigned', 'PUT', { name: 'Updated assigned farm', location: 'Notes' }, editor)).status, 200);
  assert.equal((await db.farm.findUniqueOrThrow({ where: { id: 'assigned' } })).name, 'Updated assigned farm');
  assert.equal((await call('/farms/private', 'PUT', { name: 'Forbidden' }, editor)).status, 403);
  assert.equal((await call('/farms/assigned', 'PUT', { archived: false }, editor)).status, 403);
  assert.equal((await call('/farms/assigned', 'DELETE', undefined, editor)).status, 403);
  assert.equal((await call('/farms/assigned', 'PUT', { name: 'General' }, token)).status, 200);

  await db.user.create({ data: { id: 'viewer', username: 'viewer', role: 'user', password_hash, permissions: JSON.stringify({ farm_ids: ['assigned'], record_attendance: false }), updated_at: now, created_at: now } });
  const viewer = (await call('/auth/login', 'POST', { username: 'viewer', password })).data.token;
  const setup = await call('/snapshot?view=attendance', 'GET', undefined, viewer);
  assert.equal(setup.status, 200);
  assert.deepEqual(setup.data.farms.map((farm: any) => farm.id), ['assigned'], 'Read-only staff must be able to select their assigned farms');
  assert.equal((await call('/attendance?date=2026-11-24&farm_id=assigned', 'GET', undefined, viewer)).status, 200);
  assert.equal((await call('/attendance', 'POST', { date: '2026-11-25', farm_id: 'assigned', records: { asha: '1' }, expected: { asha: null } }, viewer)).status, 403);

  for (const [id, date] of [
    ['before', '2026-12-01T18:29:59.999Z'], ['start', '2026-12-01T18:30:00.000Z'],
    ['end', '2026-12-02T18:29:59.999Z'], ['after', '2026-12-02T18:30:00.000Z'],
  ]) await db.auditLog.create({ data: { id, username: 'admin', action_type: 'QA_DATE_BOUNDARY', action_description: id, created_at: Date.parse(date) } });
  const dayLogs = await call('/logs?start_date=2026-12-02&end_date=2026-12-02&action_type=QA_DATE_BOUNDARY', 'GET', undefined, token);
  assert.equal(dayLogs.status, 200);
  assert.deepEqual(dayLogs.data.logs.map((entry: any) => entry.id).sort(), ['end', 'start'], 'Audit dates must match the displayed India calendar day');
  assert.equal((await call('/logs?start_date=2026-02-30', 'GET', undefined, token)).status, 400);
  assert.equal((await call('/logs?start_date=2026-12-03&end_date=2026-12-02', 'GET', undefined, token)).status, 400);
  const firstLog = await call('/logs?limit=1', 'GET', undefined, token);
  assert.equal(firstLog.data.logs.length, 1);
  assert.equal(firstLog.data.total, await db.auditLog.countAll(), 'Pagination must retain the complete audit count');

  const snapshot = async () => JSON.stringify(await Promise.all([
    db.user.findMany(), db.worker.findMany(), db.farm.findMany(), db.attendanceRecord.findMany(), db.payment.findMany(), db.auditLog.findMany(), db.workerChange.findMany(), db.notificationEvent.findMany(), db.paymentRequest.findMany(),
  ]));
  for (const [action, path, method, body] of [
    ['WORKER_CREATE', '/workers', 'POST', { name: 'Must roll back' }],
    ['WORKER_UPDATE', '/workers/asha', 'PUT', { phone: '123' }],
    ['WORKER_ARCHIVE', '/workers/asha', 'DELETE', undefined],
    ['FARM_CREATE', '/farms', 'POST', { name: 'Must roll back' }],
    ['FARM_UPDATE', '/farms/assigned', 'PUT', { name: 'Must roll back' }],
    ['FARM_ARCHIVE', '/farms/assigned', 'DELETE', undefined],
    ['USER_CREATE', '/users', 'POST', { username: 'rollback', password }],
    ['USER_UPDATE', '/users/target', 'PUT', { username: 'rollback' }],
    ['USER_DELETE', '/users/target', 'DELETE', undefined],
    ['ATTENDANCE_RECORD', '/attendance', 'POST', { date: '2026-11-25', farm_id: 'assigned', records: { asha: '1' }, expected: { asha: null } }],
    ['ATTENDANCE_DELETE', '/attendance?date=2026-11-24&farm_id=assigned', 'DELETE', undefined],
    ['PAYMENT_RECORD', '/payments', 'POST', { worker_id: 'asha', date: '2026-11-25', amount: 1, type: 'wage' }],
    ['PAYMENTS_DELETE_RANGE', '/payments?start_date=2026-11-24&end_date=2026-11-24', 'DELETE', undefined],
    ['PAYMENTS_CLEAR_ALL', '/payments/all', 'DELETE', undefined],
    ['AUTH_PASSWORD_CHANGE', '/auth/password', 'POST', { current_password: password, new_password: 'Another-password-123' }],
    ['AUTH_LOGOUT', '/auth/logout', 'POST', {}],
    ['AUTH_LOGIN', '/auth/login', 'POST', { username: 'admin', password }],
  ] as const) {
    const before = await snapshot();
    failAction = action;
    const response = await call(path, method, body, token);
    failAction = '';
    assert.equal(response.status, 500, `${action}: ${JSON.stringify(response.data)}`);
    assert.equal(await snapshot(), before, `${action} must roll back estate changes and its outbox when audit commit fails`);
  }
  // A retry after rollback succeeds exactly once and keeps its audit.
  const saved = await call('/workers/asha', 'PUT', { phone: '123' }, token);
  assert.equal(saved.status, 200);
  assert.equal((await db.auditLog.findMany({ where: { action_type: 'WORKER_UPDATE' } })).length, 1);
  console.log('PASS: zero estate reads for general questions, count-only overview, farm/date/worker filters before limits, complete server totals, overflow refusal, long/Unicode password distinction, legacy verification, consistent minimums and 17 route audit-failure rollbacks.');
} finally { globalThis.fetch = firestoreFetch; restore(); }
