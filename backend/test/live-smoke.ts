import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const origin = (process.env.CHANDRAGIRI_LIVE_URL || 'https://chandragiri-estate.anmaynayak712.workers.dev').replace(/\/$/, '');
const adminPassword = process.env.CHANDRAGIRI_ADMIN_PASSWORD;
const userPassword = process.env.CHANDRAGIRI_USER_PASSWORD;
const adminUsername = process.env.CHANDRAGIRI_ADMIN_USERNAME || 'admin';
const normalUsername = process.env.CHANDRAGIRI_USER_USERNAME || 'estateuser';
if (!origin.startsWith('https://') || !adminPassword || !userPassword) {
  throw new Error('Set CHANDRAGIRI_ADMIN_PASSWORD and CHANDRAGIRI_USER_PASSWORD for the HTTPS live test.');
}

type Result = { status: number; data: any; headers: Headers };
async function call(path: string, method = 'GET', body?: unknown, token?: string): Promise<Result> {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data, headers: response.headers };
}

const successes: string[] = [];
function expectStatus(result: Result, expected: number, label: string) {
  assert.equal(result.status, expected, `${label}: got ${result.status} ${JSON.stringify(result.data)}`);
  successes.push(label);
  return result.data;
}

async function main() {
  const suffix = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const testUsername = `qa-${suffix}`;
  const testPassword = `QA-${randomBytes(20).toString('base64url')}`;
  let adminToken = '';
  let normalToken = '';
  let createdUserId = '';
  let farmId = '';
  let workerId = '';
  const cleanupErrors: string[] = [];

  try {
    expectStatus(await call('/api/health'), 200, 'health');
    expectStatus(await call('/api/health/ready'), 200, 'Firestore readiness');
    const loginPage = await fetch(`${origin}/login/`, { signal: AbortSignal.timeout(25_000) });
    assert.equal(loginPage.status, 200);
    for (const header of ['content-security-policy', 'strict-transport-security', 'x-content-type-options']) {
      assert.ok(loginPage.headers.get(header), `Missing ${header} on login page`);
    }
    successes.push('HTTPS page and security headers');

    for (const path of ['/api/farms', '/api/workers', '/api/attendance', '/api/payments', '/api/users', '/api/logs']) {
      assert.equal((await call(path)).status, 401, `${path} exposed without authentication`);
    }
    successes.push('protected API reads');
    expectStatus(await call('/api/auth/login', 'POST', { username: 'admin', password: 'incorrect' }), 401, 'invalid password');

    const adminLogin = expectStatus(await call('/api/auth/login', 'POST', { username: adminUsername, password: adminPassword }), 200, 'admin sign-in');
    adminToken = adminLogin.token;
    const adminProfile = expectStatus(await call('/api/auth/profile', 'GET', undefined, adminToken), 200, 'admin profile');
    expectStatus(await call(`/api/users/${adminProfile.user.id}`, 'DELETE', undefined, adminToken), 400, 'admin self-delete denied');
    const normalLogin = expectStatus(await call('/api/auth/login', 'POST', { username: normalUsername, password: userPassword }), 200, 'normal sign-in');
    normalToken = normalLogin.token;
    assert.equal(adminProfile.user.role, 'admin');
    assert.equal((await call('/api/auth/profile', 'GET', undefined, normalToken)).data.user.role, 'user');
    expectStatus(await call('/api/auth/profile', 'GET', undefined, `${normalToken}tampered`), 401, 'tampered token');
    const directFirestore = await fetch(`https://firestore.googleapis.com/v1/projects/chandragiri-estate/databases/(default)/documents/users/${adminProfile.user.id}`, {
      signal: AbortSignal.timeout(25_000),
    });
    assert.ok([401, 403].includes(directFirestore.status), `Direct Firestore read exposed user data: HTTP ${directFirestore.status}`);
    successes.push('Firestore direct read denied');

    for (const [path, method, body] of [
      ['/api/users', 'GET', undefined], ['/api/logs', 'GET', undefined],
      ['/api/users', 'POST', { username: 'unauthorized', password: testPassword }],
      ['/api/payments/all', 'DELETE', undefined],
      ['/api/payments?start_date=2099-01-01&end_date=2099-01-02', 'DELETE', undefined],
    ] as const) {
      assert.equal((await call(path, method, body, normalToken)).status, 403, `${method} ${path} allowed a normal user`);
    }
    successes.push('normal-user RBAC denials');

    const createdUser = expectStatus(await call('/api/users', 'POST', {
      username: testUsername, password: testPassword, role: 'user', account_type: 'normal',
    }, adminToken), 201, 'admin creates user');
    createdUserId = createdUser.user.id;
    expectStatus(await call('/api/users', 'POST', {
      username: testUsername, password: testPassword, role: 'user', account_type: 'normal',
    }, adminToken), 400, 'duplicate username');
    const testLogin = expectStatus(await call('/api/auth/login', 'POST', {
      username: testUsername, password: testPassword,
    }), 200, 'new-user sign-in');
    assert.equal((await call('/api/auth/profile', 'GET', undefined, testLogin.token)).data.user.username, testUsername);
    const replacementPassword = `QA-${randomBytes(20).toString('base64url')}`;
    expectStatus(await call('/api/auth/password', 'POST', {
      current_password: testPassword, new_password: replacementPassword,
    }, testLogin.token), 403, 'self-service password changes denied');
    expectStatus(await call('/api/users/' + createdUserId, 'PUT', {
      password: replacementPassword,
    }, adminToken), 200, 'admin resets test-user password');
    const changed = expectStatus(await call('/api/auth/login', 'POST', {
      username: testUsername, password: replacementPassword,
    }), 200, 'test-user signs in after admin password reset');
    expectStatus(await call('/api/auth/profile', 'GET', undefined, testLogin.token), 401, 'old token revoked after password change');
    expectStatus(await call('/api/auth/profile', 'GET', undefined, changed.token), 200, 'replacement token works');
    expectStatus(await call('/api/auth/login', 'POST', { username: testUsername, password: testPassword }), 401, 'old password denied');
    expectStatus(await call('/api/auth/login', 'POST', { username: testUsername, password: replacementPassword }), 200, 'new password works');

    for (const path of ['/api/farms', '/api/workers', '/api/attendance', '/api/payments']) {
      expectStatus(await call(path, 'GET', undefined, normalToken), 200, `normal-user ${path} read`);
    }
    expectStatus(await call('/api/farms', 'POST', { name: '  ' }, normalToken), 400, 'farm validation');
    expectStatus(await call('/api/workers', 'POST', { name: 'Invalid', daily_wage: -1 }, normalToken), 400, 'worker validation');

    farmId = expectStatus(await call('/api/farms', 'POST', {
      name: `QA Farm ${suffix}`, location: 'Disposable live regression',
    }, normalToken), 201, 'normal-user farm create').farm.id;
    workerId = expectStatus(await call('/api/workers', 'POST', {
      name: `QA Worker ${suffix}`, role: 'Tester', daily_wage: 650,
    }, normalToken), 201, 'normal-user worker create').worker.id;
    expectStatus(await call(`/api/farms/${farmId}`, 'PUT', { location: 'Updated by normal user' }, normalToken), 200, 'normal-user farm update');
    expectStatus(await call(`/api/workers/${workerId}`, 'PUT', { daily_wage: 700 }, normalToken), 200, 'normal-user worker update');

    const date = '2099-12-30';
    expectStatus(await call('/api/attendance', 'POST', { date, farm_id: farmId, records: { [workerId]: 'wrong' } }, normalToken), 400, 'attendance validation');
    expectStatus(await call('/api/attendance', 'POST', { date, farm_id: farmId, records: { [workerId]: 'OT' } }, normalToken), 200, 'normal-user attendance create');
    const attendance = expectStatus(await call(`/api/attendance?date=${date}&farm_id=${farmId}`, 'GET', undefined, normalToken), 200, 'normal-user attendance read');
    assert.equal(attendance.records.length, 1);
    assert.equal(attendance.records[0].status, 'OT');

    expectStatus(await call('/api/payments', 'POST', { worker_id: workerId, amount: -1, date }, normalToken), 400, 'payment validation');
    for (const [type, amount] of [['advance_loan', 100], ['settlement', 40], ['wage', 75]] as const) {
      expectStatus(await call('/api/payments', 'POST', { worker_id: workerId, type, amount, date }, normalToken), 201, `normal-user ${type} payment`);
    }
    const payments = expectStatus(await call(`/api/payments?worker_id=${workerId}`, 'GET', undefined, normalToken), 200, 'normal-user payment read');
    assert.equal(payments.payments.length, 3);
    const worker = (await call('/api/workers', 'GET', undefined, normalToken)).data.workers.find((row: any) => row.id === workerId);
    assert.equal(worker.loan_amount, 60);
    assert.equal(worker.paid_amount, 75);
    successes.push('payment balance arithmetic');

    expectStatus(await call(`/api/attendance?date=${date}&farm_id=${farmId}`, 'DELETE', undefined, normalToken), 200, 'normal-user attendance delete');
    expectStatus(await call(`/api/workers/${workerId}`, 'DELETE', undefined, normalToken), 200, 'normal-user worker delete');
    assert.equal((await call(`/api/payments?worker_id=${workerId}`, 'GET', undefined, normalToken)).data.payments.length, 0);
    workerId = '';
    expectStatus(await call(`/api/farms/${farmId}`, 'DELETE', undefined, normalToken), 200, 'normal-user farm delete');
    farmId = '';
    const logs = expectStatus(await call('/api/logs?limit=5', 'GET', undefined, adminToken), 200, 'admin audit logs');
    assert.ok(logs.total >= 1);
    expectStatus(await call('/api/ai', 'POST', {}, normalToken), 400, 'AI prompt validation');
    expectStatus(await call('/api/ai', 'POST', { prompt: 'x'.repeat(4001) }, normalToken), 400, 'AI length validation');

    expectStatus(await call('/api/auth/logout', 'POST', undefined, changed.token), 200, 'new-user logout');
    expectStatus(await call('/api/auth/profile', 'GET', undefined, changed.token), 401, 'logout revokes token');
    expectStatus(await call(`/api/users/${createdUserId}`, 'DELETE', undefined, adminToken), 200, 'admin deletes test user');
    createdUserId = '';
    console.log(`LIVE PASS (${successes.length} checks): ${successes.join('; ')}`);
  } finally {
    if (adminToken) {
      for (const [id, path] of [[workerId, '/api/workers/'], [farmId, '/api/farms/'], [createdUserId, '/api/users/']] as const) {
        if (!id) continue;
        try {
          const result = await call(path + id, 'DELETE', undefined, adminToken);
          if (result.status !== 200 && result.status !== 404) cleanupErrors.push(`${path}${id}: ${result.status}`);
        } catch (error) { cleanupErrors.push(`${path}${id}: ${String(error)}`); }
      }
    }
    if (cleanupErrors.length) {
      console.error(`Cleanup needs attention: ${cleanupErrors.join('; ')}`);
      process.exitCode = 1;
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
