import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { app } from '../src/app.ts';
import { db } from '../src/db/estate.ts';
import { installFirestoreDouble } from './firestore-double.ts';

process.env.FIRESTORE_PROJECT_ID = 'demo-reliability';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.JWT_SECRET = 'isolated-reliability-test-secret-not-production';
const restore = installFirestoreDouble();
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
  for (const path of ['/health', '/workers', '/unknown']) {
    const response = await call(path);
    assert.match(response.headers, /\r\nCache-Control: no-store\r\n/i);
    assert.match(response.headers, /\r\nCDN-Cache-Control: no-store\r\n/i);
    assert.doesNotMatch(response.headers, /\r\nETag:/i);
  }
  const originalError = console.error;
  const parserErrors: any[][] = [];
  try {
    console.error = (...args: any[]) => { parserErrors.push(args); };
    const malformed = await call('/payments', 'POST', 'Invalid JSON object');
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers, /\r\nCache-Control: no-store\r\n/i);
    assert.equal(parserErrors.length, 1);
    assert.equal(parserErrors[0][1]?.type, 'entity.parse.failed');
  } finally { console.error = originalError; }
  const now = Date.now();
  await db.user.create({ data: { id: 'reliability-admin', username: 'reliability-admin', role: 'admin', password_hash: await bcrypt.hash('isolated-test-password', 8), created_at: now, updated_at: now } });
  const token = (await call('/auth/login', 'POST', { username: 'reliability-admin', password: 'isolated-test-password' })).data.token;
  await db.worker.create({ data: { id: 'retry-worker', name: 'Retry worker', created_at: now, updated_at: now } });
  const pay = (body: object) => call('/payments', 'POST', { worker_id: 'retry-worker', type: 'wage', date: '2026-11-30', ...body }, token);
  for (const amount of [true, false, null, [], [10], {}, '', ' ', -1, 0, 0.001, 10.005, 1_000_000_001]) {
    assert.equal((await pay({ amount })).status, 400, `Invalid amount accepted: ${JSON.stringify(amount)}`);
  }
  assert.equal((await db.payment.findMany()).length, 0);
  assert.equal((await db.worker.findUnique({ where: { id: 'retry-worker' } }))!.paid_amount, 0);
  for (const request_id of ['', '../bad', {}, null]) assert.equal((await pay({ amount: 10, request_id })).status, 400);
  const request_id = randomUUID();
  const attempt = { amount: 10.25, request_id, notes: 'Network retry test' };
  const simultaneous = await Promise.all([pay(attempt), pay(attempt)]);
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 201]);
  assert.equal(simultaneous[0].data.payment.id, simultaneous[1].data.payment.id);
  const replay = await pay(attempt);
  assert.equal(replay.status, 200); assert.equal(replay.data.replayed, true);
  assert.equal((await db.payment.findMany()).length, 1);
  assert.equal((await db.worker.findUnique({ where: { id: 'retry-worker' } }))!.paid_amount, 10.25);
  assert.equal((await db.auditLog.findMany({ where: { action_type: 'PAYMENT_RECORD' } })).length, 1);
  assert.equal((await pay({ ...attempt, amount: 20 })).status, 409);
  assert.equal((await pay({ ...attempt, notes: 'Changed intent' })).status, 409);
  const independent = await pay({ ...attempt, request_id: randomUUID() });
  assert.equal(independent.status, 201);
  assert.equal((await db.worker.findUnique({ where: { id: 'retry-worker' } }))!.paid_amount, 20.5);

  await db.worker.create({ data: { id: 'cents-worker', name: 'Cents worker', created_at: now, updated_at: now } });
  const cents = (amount: number, type: string) => pay({ worker_id: 'cents-worker', amount, type, request_id: randomUUID() });
  assert.equal((await cents(0.1, 'advance_loan')).status, 201);
  assert.equal((await cents(0.2, 'advance_loan')).status, 201);
  assert.equal((await db.worker.findUnique({ where: { id: 'cents-worker' } }))!.loan_amount, 0.3);
  assert.equal((await cents(0.3, 'settlement')).status, 201);
  assert.equal((await db.worker.findUnique({ where: { id: 'cents-worker' } }))!.loan_amount, 0);
  assert.equal((await cents(0.1, 'wage')).status, 201);
  assert.equal((await cents(0.2, 'wage')).status, 201);
  assert.equal((await db.worker.findUnique({ where: { id: 'cents-worker' } }))!.paid_amount, 0.3);
  const beforeFailure = (await db.payment.findMany()).length;
  assert.equal((await cents(1, 'settlement')).status, 400);
  assert.equal((await db.payment.findMany()).length, beforeFailure);

  assert.equal((await call('/payments?start_date=2026-11-30&end_date=2026-11-30', 'DELETE', undefined, token)).status, 200);
  assert.equal((await pay(attempt)).status, 409); // A delayed retry must not recreate an intentionally deleted payment.
  assert.equal((await db.payment.findMany()).length, 0);
  assert.equal((await db.worker.findUnique({ where: { id: 'retry-worker' } }))!.paid_amount, 0);
  console.log('PASS: invalid payment inputs, exact cents, atomic settlement failures, concurrent/lost-response retries, distinct payment intents, audit deduplication and retries after deletion.');
} finally { server.close(); restore(); }
