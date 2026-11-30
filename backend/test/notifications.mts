import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';
import { logAuditEvent } from '../src/services/auditService.ts';
import { mailboxPrefix, processPendingNotifications, publishSystemNotification, deliverNotificationEvent } from '../src/services/notificationService.ts';
import { notifyDevices } from '../src/services/pushService.ts';
import { configureRuntime } from '../src/config/runtime.ts';

process.env.FIRESTORE_PROJECT_ID = 'demo-notifications';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-notification-tests-not-a-production-secret';
process.env.AUTH_RELEASE = 'release-a';
const restore = installFirestoreDouble();
const firestoreFetch = globalThis.fetch;
const pushes: string[] = [];
let pushStatus = 201;
let failCompletion = false;
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url.startsWith('https://fcm.googleapis.com/')) { pushes.push(url); assert.equal((options?.body as Uint8Array).byteLength, 0); return new Response(null, { status: pushStatus }); }
  if (failCompletion && url.endsWith(':commit')) {
    const writes = JSON.parse(String(options?.body)).writes;
    if (writes.some((write: any) => write.update?.name.includes('/notificationEvents/') && write.update.fields.completed?.booleanValue === true)) {
      failCompletion = false; return Response.json({ error: { status: 'UNAVAILABLE' } }, { status: 503 });
    }
  }
  return firestoreFetch(input, options);
};
const server = http.createServer(app);
async function call(path: string, method = 'GET', body?: unknown, token?: string) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const chunks: Buffer[] = [];
  const raw = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out: ${method} ${path}`)), 10000);
    const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk)); const text = Buffer.concat(chunks).toString(), split = text.indexOf('\r\n\r\n');
      const size = Number(/content-length: (\d+)/i.exec(text.slice(0, split))?.[1]);
      if (split !== -1 && Number.isFinite(size) && Buffer.byteLength(text.slice(split + 4)) >= size) { clearTimeout(timeout); resolve(text); socket.destroy(); }
      callback();
    } });
    server.emit('connection', socket);
    socket.push(`${method} /api${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n${token ? `Authorization: Bearer ${token}\r\n` : ''}Connection: close\r\n\r\n${payload}`);
  });
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]), data: JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4)), headers: raw.slice(0, raw.indexOf('\r\n\r\n')) };
}
try {
  const now = Date.now(), password_hash = await bcrypt.hash('notification-test-password', 12);
  for (const data of [
    { id: 'admin', username: 'admin', role: 'admin', permissions: null },
    { id: 'alice', username: 'alice', role: 'user', permissions: JSON.stringify({ farm_ids: ['farm-a'] }) },
    { id: 'bob', username: 'bob', role: 'user', permissions: JSON.stringify({ farm_ids: ['farm-b'] }) },
    { id: 'estate', username: 'estate', role: 'user', permissions: null },
    { id: 'none', username: 'none', role: 'user', permissions: JSON.stringify({ farm_ids: [] }) },
    { id: 'expired', username: 'expired', role: 'user', account_type: 'time_bound', expires_at: now - 1 },
  ]) await db.user.create({ data: { ...data, password_hash, created_at: now, updated_at: now } });
  await db.user.create({ data: { id: 'legacy', username: 'legacy', role: 'user', password_hash, updated_at: now } });
  for (const id of ['farm-a', 'farm-b']) await db.farm.create({ data: { id, name: id, created_at: now, updated_at: now } });
  await db.worker.create({ data: { id: 'worker', name: 'Test Worker', created_at: now, updated_at: now } });
  const login = async (username: string) => { const result = await call('/auth/login', 'POST', { username, password: 'notification-test-password' }); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data.token as string; };
  let admin = await login('admin'), alice = await login('alice'), bob = await login('bob'), estate = await login('estate');
  const none = await login('none');
  const legacy = await login('legacy');
  assert.equal((await call('/notifications')).status, 401);
  assert.equal((jwt.decode(admin) as any).release, 'release-a');
  assert.equal((jwt.decode(admin) as any).exp - (jwt.decode(admin) as any).iat, 7 * 24 * 60 * 60);
  const endpoint = (id: string) => `https://fcm.googleapis.com/test-${id}`;
  const subscribe = async (id: string, token: string) => assert.equal((await call('/notifications/subscribe', 'POST', { endpoint: endpoint(id) }, token)).status, 200);
  for (const [id, token] of [['admin', admin], ['alice', alice], ['bob', bob], ['estate', estate]]) await subscribe(id, token);
  const inbox = async (token: string, before?: string) => { const r = await call('/notifications' + (before ? `?before=${encodeURIComponent(before)}` : ''), 'GET', undefined, token); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.headers, /Cache-Control: no-store/i); return r.data; };
  const attendance = async (status: string) => {
    const read = await call('/attendance?date=2026-11-30&farm_id=farm-a', 'GET', undefined, admin);
    assert.equal((await call('/attendance', 'POST', { date: '2026-11-30', farm_id: 'farm-a', records: { worker: status }, expected: { worker: read.data.versions.worker ?? null } }, admin)).status, 200);
  };
  await attendance('1');
  assert.deepEqual([...pushes].sort(), [endpoint('admin'), endpoint('alice'), endpoint('estate')].sort());
  assert.equal((await inbox(alice)).unread, 1); assert.equal((await inbox(bob)).unread, 0); assert.equal((await inbox(none)).notifications.length, 0);
  assert.equal((await inbox(legacy)).unread, 1, 'Existing accounts without a creation timestamp must still receive eligible alerts');
  const aliceFirst = (await inbox(alice)).notifications[0].id, adminFirst = (await inbox(admin)).notifications[0].id;
  assert.equal((await call('/notifications/read', 'POST', { ids: [adminFirst] }, alice)).status, 403);
  assert.equal((await call('/notifications/read', 'POST', { ids: [aliceFirst] }, alice)).status, 200);
  assert.equal((await inbox(alice)).unread, 0); assert.equal((await inbox(admin)).unread, 1);
  assert.equal((await call('/notifications/read', 'POST', { ids: [aliceFirst] }, alice)).status, 200);
  await attendance('0.5');
  const aliceSecond = (await inbox(alice)).notifications.find((item: any) => !item.read_at).id;
  assert.equal((await call('/notifications/read', 'POST', { ids: [aliceSecond, adminFirst] }, alice)).status, 403);
  assert.equal((await inbox(alice)).unread, 1, 'A rejected mixed-account request must not partially mark alerts read');
  assert.equal((await call('/notifications?before=another-account', 'GET', undefined, alice)).status, 400);
  assert.equal((await call('/notifications/read', 'POST', { ids: [aliceSecond, aliceSecond] }, alice)).status, 400);

  const aliceBefore = (await inbox(alice)).notifications.length;
  pushes.length = 0;
  assert.equal((await call('/payments', 'POST', { worker_id: 'worker', amount: 25, date: '2026-11-30', request_id: randomUUID() }, admin)).status, 201);
  assert.equal((await inbox(alice)).notifications.length, aliceBefore);
  assert.deepEqual([...pushes].sort(), [endpoint('admin'), endpoint('estate')].sort());
  assert((await inbox(estate)).notifications.some((item: any) => item.title === 'Payment records updated'));

  assert.equal((await call('/auth/logout', 'POST', {}, alice)).status, 200);
  assert.equal((await call('/notifications', 'GET', undefined, alice)).status, 401);
  pushes.length = 0;
  await attendance('0');
  assert.equal(pushes.includes(endpoint('alice')), false, 'Logging out must stop future push delivery');
  alice = await login('alice');
  assert((await inbox(alice)).unread >= 2, 'Missed notifications must be waiting after login');
  await subscribe('alice', alice);
  pushes.length = 0; await notifyDevices('alice'); assert.deepEqual(pushes, [endpoint('alice')]);

  configureRuntime({ CF_VERSION_METADATA: { id: 'release-b' } });
  const oldSession = await call('/auth/profile', 'GET', undefined, admin);
  assert.equal(oldSession.status, 401); assert.equal(oldSession.data.code, 'RELEASE_CHANGED');
  pushes.length = 0; await notifyDevices(); assert.equal(pushes.length, 0, 'Old-release push subscriptions must be inactive');
  admin = await login('admin'); alice = await login('alice'); bob = await login('bob'); estate = await login('estate');
  assert.equal((jwt.decode(admin) as any).release, 'release-b');
  assert.equal((await call('/auth/profile', 'GET', undefined, admin)).status, 200);
  assert((await inbox(alice)).notifications.length > 0, 'Deployment must not erase saved inbox history');
  const forged = admin.slice(0, -8) + 'tampered'; assert.equal((await call('/notifications', 'GET', undefined, forged)).status, 401);
  const expired = jwt.sign({ id: 'admin', revision: now, release: 'release-b', exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET);
  assert.equal((await call('/notifications', 'GET', undefined, expired)).status, 401);

  await db.user.update({ where: { id: 'alice' }, data: { permissions: JSON.stringify({ farm_ids: ['farm-b'] }), updated_at: Date.now() + 1 } });
  assert.equal((await call('/notifications', 'GET', undefined, alice)).status, 401);
  alice = await login('alice');
  assert.equal((await inbox(alice)).notifications.length, 0); assert.equal((await inbox(alice)).unread, 0);
  assert.equal((await call('/notifications/read', 'POST', { ids: [aliceSecond] }, alice)).status, 403);

  const prefix = mailboxPrefix('alice');
  const pageTime = Date.now() + 1000;
  for (let i = 0; i < 65; i++) {
    const id = createHash('sha256').update(`page-${i}`).digest('hex');
    await db.notification.create({ data: { id, event_id: `page-${i}`, user_id: 'alice', scope: 'farm', farm_id: 'farm-b', title: `Page ${i}`, message: 'Test', url: '/attendance/', created_at: pageTime + i,
      read_at: null, unread_owner: 'alice', unread_scope: `${prefix}farm:farm-b`, sort_key: `${prefix}${String(pageTime + i).padStart(16, '0')}:${id}` } });
  }
  const pageOne = await inbox(alice), pageTwo = await inbox(alice, pageOne.next_cursor);
  assert.equal(pageOne.notifications.length, 50); assert.equal(pageOne.unread, 65);
  assert.equal(pageTwo.notifications.length, 15); assert.equal(pageTwo.next_cursor, null);
  const allIds = [...pageOne.notifications, ...pageTwo.notifications].map((item: any) => item.id);
  assert.equal(new Set(allIds).size, 65);
  assert.equal((await call('/notifications/read', 'POST', { ids: allIds }, alice)).status, 200);
  assert.equal((await inbox(alice)).unread, 0);

  const adminBefore = (await inbox(admin)).unread, estateBefore = (await inbox(estate)).unread;
  await publishSystemNotification('test-monthly-reminder', 'Monthly export', 'Download the monthly export.');
  await publishSystemNotification('test-monthly-reminder', 'Monthly export', 'Download the monthly export.');
  assert.equal((await inbox(admin)).unread, adminBefore + 1); assert.equal((await inbox(estate)).unread, estateBefore);

  const eventId = 'retry-outbox-event';
  await db.notificationEvent.create({ data: { id: eventId, scope: 'farm', farm_id: 'farm-b', title: 'Retry test', message: 'Test', url: '/attendance/', created_at: Date.now() + 10, completed: false } });
  failCompletion = true;
  const originalWarn = console.error; console.error = () => {};
  try { await assert.rejects(deliverNotificationEvent(eventId)); } finally { console.error = originalWarn; }
  assert.equal((await db.notificationEvent.findUnique({ where: { id: eventId } }))!.completed, false);
  const countAfterPartial = (await db.notification.findMany({ where: { event_id: eventId } })).length;
  assert(countAfterPartial > 0);
  await processPendingNotifications(); await processPendingNotifications();
  assert.equal((await db.notification.findMany({ where: { event_id: eventId } })).length, countAfterPartial);
  assert.equal((await db.notificationEvent.findUnique({ where: { id: eventId } }))!.completed, true);
  const concurrentId = 'concurrent-notification';
  await db.notificationEvent.create({ data: { id: concurrentId, scope: 'farm', farm_id: 'farm-b', title: 'Concurrent event', message: 'Test', url: '/attendance/', created_at: Date.now() + 10, completed: false } });
  await Promise.all([deliverNotificationEvent(concurrentId), deliverNotificationEvent(concurrentId)]);
  const concurrentMessages = await db.notification.findMany({ where: { event_id: concurrentId } });
  assert.equal(new Set(concurrentMessages.map(row => row.user_id)).size, concurrentMessages.length);
  await subscribe('admin', admin);
  const beforePushFailure = (await inbox(admin)).unread;
  const originalWarning = console.warn;
  const providerWarnings: unknown[][] = [];
  pushStatus = 503;
  try {
    console.warn = (...args: unknown[]) => { providerWarnings.push(args); };
    await attendance('0.5');
  } finally { pushStatus = 201; console.warn = originalWarning; }
  assert(providerWarnings.length > 0);
  assert.equal((await inbox(admin)).unread, beforePushFailure + 1, 'A push-provider outage must not lose the saved alert or fail the attendance save');
  await logAuditEvent({ action_type: 'AUTH_LOGIN', action_description: 'No notification spam for login', username: 'admin' });
  console.log('PASS: saved missed alerts, role/farm isolation and revocation, precise unread counts, idempotent reads, pagination, scoped/generic push, logout, expiry, deployment invalidation, administrator-only reminders and outbox retries without duplicates.');
} finally { server.close(); configureRuntime({}); restore(); }
