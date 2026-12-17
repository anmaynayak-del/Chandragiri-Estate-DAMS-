import assert from 'node:assert/strict';
import http from 'node:http';
import { Duplex } from 'node:stream';
import bcrypt from 'bcryptjs';
import { app } from '../src/app';
import { db } from '../src/db/estate';
import { installFirestoreDouble } from './firestore-double';
import { attendanceValue, rateAt } from '../src/services/wages';

async function main() {
  const mock = process.argv.includes('--mock-firestore');
  if (mock) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
    process.env.FIRESTORE_PROJECT_ID = 'demo-chandragiri-smoke';
    process.env.GEMINI_API_KEY = 'test-key';
  }
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIRESTORE_PROJECT_ID?.startsWith('demo-')) {
    throw new Error('Use a Firestore emulator and a disposable demo-* project.');
  }
  process.env.JWT_SECRET = 'local-smoke-test-secret-do-not-use-in-production';
  const restoreFetch = mock ? installFirestoreDouble() : undefined;
  if ((await db.user.findMany()).length !== 0) {
    throw new Error('Smoke test database must be empty');
  }
  const server = http.createServer(app);
  try {
    const call = async (path: string, method = 'GET', body?: unknown, token?: string) => {
      const draft = body as any;
      if (path === '/attendance' && method === 'POST' && draft?.date && draft?.farm_id && draft?.records && typeof draft.records === 'object' && !Array.isArray(draft.records) && !Object.hasOwn(draft, 'expected')) {
        const latest = await call(`/attendance?date=${draft.date}&farm_id=${draft.farm_id}`, 'GET', undefined, token);
        body = { ...draft, expected: Object.fromEntries(Object.keys(draft.records).map((id) => [id, latest.data.versions?.[id] ?? null])) };
      }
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

    assert.equal((await call('/health')).status, 200);
    assert.equal((await call('/health/ready')).status, 200);
    assert.equal((await call('/unknown')).status, 404);
    assert.equal((await call('/workers')).status, 401);
    assert.equal((await call('/snapshot?view=dashboard')).status, 401);
    assert.equal((await call('/ai/status')).status, 401);
    assert.equal((await call('/ai/transcribe', 'POST', {})).status, 401);
    const now = Date.now();
    await db.user.create({ data: {
      username: 'smoke-admin', password_hash: await bcrypt.hash('test-password', 8), role: 'admin',
      created_at: now, updated_at: now,
    } });
    await db.user.create({ data: {
      username: 'smoke-user', password_hash: await bcrypt.hash('user-password', 8), role: 'user',
      created_at: now, updated_at: now,
    } });
    assert.equal((await call('/auth/login', 'POST', { username: 'smoke-admin', password: 'wrong' })).status, 401);
    const login = await call('/auth/login', 'POST', { username: 'smoke-admin', password: 'test-password' });
    assert.equal(login.status, 200);
    let token = login.data.token as string;
    assert.equal((await call('/users', 'GET', undefined, token)).data.users.length, 2);
    const createdUser = await call('/users', 'POST', { username: 'new-user', password: 'test-password-12' }, token);
    assert.equal(createdUser.status, 201, JSON.stringify(createdUser.data));
    assert.equal((await call('/users', 'POST', { username: 'new-user', password: 'test-password-12' }, token)).status, 400);
    assert.equal((await call('/users/' + createdUser.data.user.id, 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/auth/profile', 'GET', undefined, token)).data.user.username, 'smoke-admin');
    assert.equal((await call('/auth/password', 'POST', { current_password: 'test-password', new_password: '' }, token)).status, 400);
    assert.equal((await call('/auth/password', 'POST', { current_password: 'wrong', new_password: 'a-long-new-password' }, token)).status, 403);
    assert.equal((await call('/auth/password', 'POST', { current_password: 'test-password', new_password: 'x' }, token)).status, 400);
    const passwordChange = await call('/auth/password', 'POST', { current_password: 'test-password', new_password: 'replacement-password-12' }, token);
    assert.equal(passwordChange.status, 200);
    assert.equal((await call('/auth/profile', 'GET', undefined, token)).status, 401);
    token = passwordChange.data.token;
    assert.equal((await call('/auth/profile', 'GET', undefined, token)).status, 200);
    assert.equal((await call('/auth/login', 'POST', { username: 'smoke-admin', password: 'test-password' })).status, 401);
    assert.equal((await call('/auth/login', 'POST', { username: 'smoke-admin', password: 'replacement-password-12' })).status, 200);
    const userLogin = await call('/auth/login', 'POST', { username: 'smoke-user', password: 'user-password' });
    assert.equal(userLogin.status, 200);
    const userToken = userLogin.data.token as string;
    assert.equal(typeof (await call('/ai/status', 'GET', undefined, userToken)).data.available, 'boolean');
    assert.equal((await call('/users', 'GET', undefined, userToken)).status, 403);
    assert.equal((await call('/users', 'POST', { username: 'unauthorized', password: 'test-password-12' }, userToken)).status, 403);
    assert.equal((await call('/payments/all', 'DELETE', undefined, userToken)).status, 403);
    assert.equal((await call('/payments?start_date=2026-11-01&end_date=2026-11-02', 'DELETE', undefined, userToken)).status, 403);
    assert.equal((await call('/logs', 'GET', undefined, userToken)).status, 403);
    assert.equal((await call('/auth/profile', 'GET', undefined, `${userToken}tampered`)).status, 401);

    assert.equal((await call('/farms', 'POST', { name: 'Denied staff farm' }, userToken)).status, 403);
    const userFarm = await call('/farms', 'POST', { name: 'Normal-user farm' }, token);
    assert.equal(userFarm.status, 201);
    assert.equal((await call('/workers', 'POST', { name: 'Denied staff worker' }, userToken)).status, 403);
    const userWorker = await call('/workers', 'POST', { name: 'Normal-user worker' }, token);
    assert.equal(userWorker.status, 201);
    assert.equal((await call('/farms/' + userFarm.data.farm.id, 'PUT', { location: 'Managed by user' }, userToken)).status, 200);
    assert.equal((await call('/workers/' + userWorker.data.worker.id, 'PUT', { daily_wage: 650, effective_from: '2026-11-01', expected_updated_at: userWorker.data.worker.updated_at }, userToken)).status, 200);
    const secondWorker = await call('/workers', 'POST', { name: 'Normal-user worker two' }, token);
    assert.equal(secondWorker.status, 201);
    const aiPreview = await call('/ai', 'POST', {
      prompt: 'mark attendance for Normal-user worker half day,\nNormal-user worker two full day,\nNormal-user farm,\n2026-11-20',
    }, userToken);
    assert.equal(aiPreview.status, 200, JSON.stringify(aiPreview.data));
    assert.equal(aiPreview.data.mode, 'confirm');
    assert.equal((await call('/attendance?date=2026-11-20', 'GET', undefined, userToken)).data.records.length, 0);
    const aiNo = await call('/ai', 'POST', { prompt: 'no', pendingToken: aiPreview.data.pendingToken }, userToken);
    assert.equal(aiNo.data.mode, 'edit', JSON.stringify(aiNo));
    const aiEdited = await call('/ai', 'POST', { prompt: 'Normal-user worker full day', pendingToken: aiNo.data.pendingToken }, userToken);
    assert.equal(aiEdited.data.mode, 'confirm');
    assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: aiEdited.data.pendingToken }, token)).status, 400);
    assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: aiEdited.data.pendingToken }, userToken)).data.changed, true);
    const aiSaved = await call('/attendance?date=2026-11-20', 'GET', undefined, userToken);
    assert.equal(aiSaved.data.records.length, 2);
    const aiAudit = (await call('/logs?action_type=AI_ATTENDANCE_CHANGE', 'GET', undefined, token)).data.logs[0];
    assert.match(aiAudit.details.prompts[0], /mark attendance/);
    assert.equal(aiAudit.details.prompts.at(-1), 'yes');
    assert.equal(aiSaved.data.records.every((record: { status: string }) => record.status === '1'), true);
    assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: aiPreview.data.pendingToken }, userToken)).status, 409);
    const removePreview = await call('/ai', 'POST', { prompt: 'remove attendance for Normal-user worker, Normal-user farm, 2026-11-20' }, userToken);
    assert.equal(removePreview.data.mode, 'confirm');
    assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: removePreview.data.pendingToken }, userToken)).data.changed, true);
    assert.equal((await call('/attendance?date=2026-11-20', 'GET', undefined, userToken)).data.records.length, 1);
    assert.equal((await call('/attendance?date=2026-11-20&farm_id=' + userFarm.data.farm.id, 'DELETE', undefined, userToken)).status, 403);
    assert.equal((await call('/attendance?date=2026-11-20', 'GET', undefined, userToken)).data.records.length, 1);
    assert.equal((await call('/attendance?date=2026-11-20&farm_id=' + userFarm.data.farm.id, 'DELETE', undefined, token)).data.count, 1);
    assert.equal((await call('/workers/' + secondWorker.data.worker.id, 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/attendance', 'POST', {
      date: '2026-11-15', farm_id: userFarm.data.farm.id, records: { [userWorker.data.worker.id]: '1' },
    }, userToken)).status, 200);
    assert.equal((await call('/attendance?date=2026-11-15', 'GET', undefined, userToken)).data.records.length, 1);
    assert.equal((await call('/payments', 'POST', {
      worker_id: userWorker.data.worker.id, amount: 50, type: 'wage', date: '2026-11-15',
    }, userToken)).status, 201);
    assert.equal((await call('/payments?worker_id=' + userWorker.data.worker.id, 'GET', undefined, userToken)).data.payments.length, 1);
    const dashboardSnapshot = await call('/snapshot?view=dashboard', 'GET', undefined, userToken);
    assert.equal(dashboardSnapshot.status, 200);
    assert.equal(dashboardSnapshot.data.farms.some((farm: { id: string }) => farm.id === userFarm.data.farm.id), true);
    assert.equal(dashboardSnapshot.data.attendanceRecords.length, 1);
    const paymentsSnapshot = await call('/snapshot?view=payments', 'GET', undefined, userToken);
    assert.equal(paymentsSnapshot.status, 200);
    assert.equal(paymentsSnapshot.data.payments[0].worker.name, userWorker.data.worker.name);
    assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, userToken)).data.workers.length, 1);
    assert.equal((await call('/snapshot?view=invalid', 'GET', undefined, userToken)).status, 400);
    assert.equal((await call('/attendance?date=2026-11-15&farm_id=' + userFarm.data.farm.id, 'DELETE', undefined, userToken)).status, 403);
    assert.equal((await call('/attendance?date=2026-11-15', 'GET', undefined, userToken)).data.records.length, 1);
    assert.equal((await call('/attendance?date=2026-11-15&farm_id=' + userFarm.data.farm.id, 'DELETE', undefined, token)).data.count, 1);
    assert.equal((await call('/workers/' + userWorker.data.worker.id, 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/farms/' + userFarm.data.farm.id, 'DELETE', undefined, token)).status, 200);

    await db.user.create({ data: {
      username: 'expired-user', password_hash: await bcrypt.hash('expired-password', 8), role: 'user',
      account_type: 'time_bound', expires_at: now - 1, created_at: now, updated_at: now,
    } });
    assert.equal((await call('/auth/login', 'POST', { username: 'expired-user', password: 'expired-password' })).status, 403);

    const farm = await call('/farms', 'POST', { name: 'Smoke farm' }, token);
    assert.equal(farm.status, 201);
    assert.equal((await call('/farms', 'GET', undefined, token)).data.farms.length, 1);
    assert.equal((await call('/farms/' + farm.data.farm.id, 'PUT', { location: 'Updated' }, token)).data.farm.location, 'Updated');
    const worker = await call('/workers', 'POST', { name: 'Smoke worker', daily_wage: 500 }, token);
    assert.equal(worker.status, 201);
    assert.equal((await call('/workers', 'POST', { name: 'Invalid', daily_wage: -3 }, token)).status, 400);
    const workerId = worker.data.worker.id as string;
    assert.equal((await call('/workers/' + workerId, 'PUT', { phone: '12345' }, token)).data.worker.phone, '12345');
    const attendance = await call('/attendance', 'POST', {
      date: '2026-11-16', farm_id: farm.data.farm.id, records: { [workerId]: '1' },
    }, token);
    assert.equal(attendance.status, 200);
    assert.equal((await call('/attendance?date=2026-11-16', 'GET', undefined, token)).data.records.length, 1);
    // Status updates must replace the same record and preserve another day's data.
    assert.equal((await call('/attendance', 'POST', {
      date: '2026-11-15', farm_id: farm.data.farm.id, records: { [workerId]: '1' },
    }, token)).status, 200);
    assert.equal((await call('/attendance', 'POST', {
      date: '2026-11-16', farm_id: farm.data.farm.id, records: { [workerId]: '0' },
    }, token)).status, 200);
    const absentReload = await call('/attendance?date=2026-11-16&farm_id=' + farm.data.farm.id, 'GET', undefined, token);
    assert.equal(absentReload.data.records.length, 1);
    assert.equal(absentReload.data.records[0].status, '0');
    assert.equal(absentReload.data.attendance['2026-11-16'][farm.data.farm.id][workerId], '0');
    assert.equal((await call('/attendance?date=2026-11-15', 'GET', undefined, token)).data.records[0].status, '1');
    assert.equal((await call('/attendance?date=2026-11-15&farm_id=' + farm.data.farm.id, 'DELETE', undefined, token)).data.count, 1);
    assert.equal((await call('/attendance', 'POST', {
      date: '2026-11-16', farm_id: farm.data.farm.id, records: { [workerId]: '0.5' },
    }, token)).status, 200);
    const month = await call('/attendance?month=2026-11', 'GET', undefined, token);
    assert.equal(month.data.records.length, 1);
    assert.equal(month.data.records[0].status, '0.5');

    // Check real report arithmetic and filtered export permissions.
    assert.equal((await call('/attendance', 'POST', { date: '2026-11-17', farm_id: farm.data.farm.id, records: { [workerId]: 'OT' } }, token)).status, 200);
    const report = await call('/reports?start=2026-11-16&end=2026-11-17&farms=' + farm.data.farm.id + '&audit=true', 'GET', undefined, token);
    assert.equal(report.status, 200, JSON.stringify(report.data));
    const wageRows = report.data.sheets.find((sheet: any) => sheet.name === 'MW-26').rows;
    const wageRow = wageRows.find((row: any[]) => row[1] === 'Smoke worker');
    assert.equal(wageRow[3].value, 1.5);
    assert.equal(wageRow[wageRows[0].indexOf('Total Earned')].value, 830); // 1.5 * 500 + 80 overtime.
    assert.match(wageRow[wageRows[0].indexOf('Total Earned')].formula, /SUM/);
    assert.equal((await call('/reports?audit=true', 'GET', undefined, userToken)).status, 403);
    assert.equal((await call('/reports?start=2026-11-19&end=2026-11-17', 'GET', undefined, token)).status, 400);
    assert.equal((await call('/backup', 'GET', undefined, userToken)).status, 403);
    assert.equal((await call('/backup/sync', 'POST', {}, userToken)).status, 403);
    assert.equal((await call('/auth/password', 'POST', { current_password: 'user-password', new_password: 'unauthorized-password' }, userToken)).status, 403);
    assert.equal((await call('/notifications/subscribe', 'POST', { endpoint: 'https://example.com/private' }, userToken)).status, 400);
    const notificationKey = await call('/notifications/key', 'GET', undefined, userToken);
    assert.equal(notificationKey.status, 200);
    assert.equal(Buffer.from(notificationKey.data.publicKey, 'base64url').length, 65);
    assert.equal('privateKey' in notificationKey.data, false);
    assert.equal((await call('/attendance?date=2026-11-17&farm_id=' + farm.data.farm.id, 'DELETE', undefined, token)).data.count, 1);

    // Restricted accounts cannot bypass the form through API or AI requests.
    const limited = await call('/users', 'POST', { username: 'limited-user', password: 'limited-password-12', permissions: { farm_ids: [] } }, token);
    assert.equal(limited.status, 201);
    let limitedToken = (await call('/auth/login', 'POST', { username: 'limited-user', password: 'limited-password-12' })).data.token;
    assert.equal((await call('/attendance', 'POST', { date: '2026-11-17', farm_id: farm.data.farm.id, records: { [workerId]: '1' } }, limitedToken)).status, 403);
    assert.equal((await call('/attendance?date=2026-11-17', 'DELETE', undefined, limitedToken)).status, 403);
    assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, limitedToken)).data.farms.length, 0);
    assert.equal((await call('/ai', 'POST', { prompt: 'Smoke worker full day, Smoke farm, 2026-11-17' }, limitedToken)).data.mode, undefined);
    assert.equal((await call('/users/' + limited.data.user.id, 'PUT', { username: 'renamed-user', password: 'replacement-password-12', permissions: { farm_ids: [farm.data.farm.id] } }, token)).status, 200);
    assert.equal((await call('/auth/profile', 'GET', undefined, limitedToken)).status, 401);
    assert.equal((await call('/auth/login', 'POST', { username: 'limited-user', password: 'limited-password-12' })).status, 401);
    const renamedLogin = await call('/auth/login', 'POST', { username: 'renamed-user', password: 'replacement-password-12' });
    assert.equal(renamedLogin.status, 200);
    limitedToken = renamedLogin.data.token;
    assert.equal((await call('/snapshot?view=attendance', 'GET', undefined, limitedToken)).data.farms.length, 1);
    assert.equal((await call('/users/' + limited.data.user.id, 'PUT', { username: 'smoke-admin' }, token)).status, 400);
    const ordered = await call('/ai', 'POST', { prompt: '2026-11-17 - Smoke farm - Smoke worker half day' }, limitedToken);
    assert.equal(ordered.data.mode, 'confirm', JSON.stringify(ordered.data));
    assert.equal((await call('/ai', 'POST', { prompt: 'yes', pendingToken: ordered.data.pendingToken }, limitedToken)).data.changed, true);
    assert.equal((await call('/attendance?date=2026-11-17&farm_id=' + farm.data.farm.id, 'DELETE', undefined, token)).data.count, 1);
    assert.equal((await call('/users/' + limited.data.user.id, 'DELETE', undefined, token)).status, 200);

    const pay = (type: string, amount: number, date: string) => call('/payments', 'POST', { worker_id: workerId, type, amount, date }, token);
    assert.equal((await pay('advance_loan', 100, '2026-11-01')).status, 201);
    assert.equal((await pay('settlement', 75, '2026-11-02')).status, 201);
    assert.equal((await pay('settlement', 30, '2026-11-03')).status, 400);
    assert.equal((await pay('wage', -10, '2026-11-03')).status, 400);
    assert.equal((await pay('wage', 200, '2026-11-03')).status, 201);
    const payments = await call(`/payments?worker_id=${workerId}&start_date=2026-11-02`, 'GET', undefined, token);
    assert.equal(payments.data.payments.length, 2);
    assert.equal(payments.data.payments[0].worker.name, 'Smoke worker');
    assert.equal((await call('/payments?start_date=2026-11-01&end_date=2026-11-01', 'DELETE', undefined, token)).status, 409);
    let current = await call('/workers', 'GET', undefined, token);
    assert.equal(current.data.workers[0].loan_amount, 25);
    assert.equal((await call('/payments?start_date=2026-11-02&end_date=2026-11-02', 'DELETE', undefined, token)).status, 200);
    current = await call('/workers', 'GET', undefined, token);
    assert.equal(current.data.workers[0].loan_amount, 100);
    assert.equal(current.data.workers[0].paid_amount, 200);
    assert.equal((await call('/payments/all', 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/workers', 'GET', undefined, token)).data.workers[0].paid_amount, 0);
    assert.equal((await call('/attendance?date=2026-11-16', 'DELETE', undefined, token)).data.count, 1);
    assert.equal((await call('/farms/' + farm.data.farm.id, 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/workers/' + workerId, 'DELETE', undefined, token)).status, 200);
    assert.equal((await call('/logs?action_type=PAYMENT_RECORD&limit=1', 'GET', undefined, token)).data.total, 4);
    assert.equal((await call('/logs', 'GET', undefined, userLogin.data.token)).status, 403);
    assert.equal((await call('/ai', 'POST', {}, token)).status, 400);
    if (mock) {
      process.env.GEMINI_API_KEYS = JSON.stringify(['rate-limited-test', 'test-key']);
      assert.match((await call('/ai', 'POST', { prompt: 'Summarize the estate' }, token)).data.reply, /Estate record counts/);
      assert.equal((await call('/ai', 'POST', { prompt: 'Explain photosynthesis' }, token)).data.reply, 'Test assistant response');
      delete process.env.GEMINI_API_KEYS;
    }
    // Dated wages and hourly work use disposable records in this isolated database.
    const featureFarm = (await call('/farms', 'POST', { name: 'Wage feature farm' }, token)).data.farm.id;
    const daily = (await call('/workers', 'POST', { name: 'Dated worker', daily_wage: 300 }, token)).data.worker;
    const mark = (id: string, date: string, status: string) => call('/attendance', 'POST', { date, farm_id: featureFarm, records: { [id]: status } }, token);
    assert.equal((await mark(daily.id, '2026-01-31', '1')).status, 200);
    assert.equal((await mark(daily.id, '2026-02-01', '1')).status, 200);
    assert.equal((await call('/workers/' + daily.id, 'PUT', { daily_wage: 325 }, token)).status, 400);
    const raised = await call('/workers/' + daily.id, 'PUT', { daily_wage: 325, effective_from: '2026-02-01' }, token);
    assert.equal(raised.status, 200, JSON.stringify(raised.data));
    assert.equal(attendanceValue(raised.data.worker, { date: '2026-01-31', status: '1' }).base, 300);
    assert.equal(attendanceValue(raised.data.worker, { date: '2026-02-01', status: '1' }).base, 325);
    assert.equal((await call('/workers/' + daily.id, 'PUT', { daily_wage: 400, effective_from: '2026-01-01' }, token)).status, 400);
    assert.equal((await call('/workers/' + daily.id, 'PUT', { daily_wage: 400, effective_from: '2026-03-01', expected_updated_at: 1 }, token)).status, 409);
    assert.equal((await call('/workers/' + daily.id, 'PUT', { employment_type: 'hourly', hourly_rate: 50, effective_from: '2026-02-01' }, token)).status, 400);
    const hourlyResult = await call('/workers', 'POST', { name: 'Hourly JCB', role: 'JCB', employment_type: 'hourly', hourly_rate: 50 }, token);
    assert.equal(hourlyResult.status, 201, JSON.stringify(hourlyResult.data));
    const hourly = hourlyResult.data.worker;
    assert.equal((await mark(hourly.id, '2026-01-31', 'H:2.5')).status, 200);
    assert.equal((await mark(hourly.id, '2026-02-01', 'H:3')).status, 200);
    assert.equal((await mark(hourly.id, '2026-02-01', '1')).status, 400);
    assert.equal((await mark(hourly.id, '2026-02-01', 'H:25')).status, 400);
    assert.equal((await mark(daily.id, '2026-02-01', 'H:2')).status, 400);
    const hourlyRaised = await call('/workers/' + hourly.id, 'PUT', { hourly_rate: 60, effective_from: '2026-02-01' }, token);
    assert.equal(hourlyRaised.status, 200, JSON.stringify(hourlyRaised.data));
    assert.equal(attendanceValue(hourlyRaised.data.worker, { date: '2026-01-31', status: 'H:2.5' }).base, 125);
    assert.equal(attendanceValue(hourlyRaised.data.worker, { date: '2026-02-01', status: 'H:3' }).base, 180);
    assert.equal((await mark(hourly.id, '2026-02-01', 'H:3.5')).status, 200);
    const changeCount = (await call('/workers/changes', 'GET', undefined, token)).data.changes.length;
    assert.equal((await mark(hourly.id, '2026-02-01', 'H:3.5')).status, 200);
    const featureChanges = (await call('/workers/changes', 'GET', undefined, token)).data.changes;
    assert.equal(featureChanges.length, changeCount);
    assert.ok(featureChanges.some((change: any) => change.kind === 'HOURS_CHANGE' && change.before === '3' && change.after === '3.5'));
    const reloaded = await call('/attendance?date=2026-02-01&farm_id=' + featureFarm, 'GET', undefined, token);
    assert.equal(reloaded.data.attendance['2026-02-01'][featureFarm][hourly.id], 'H:3.5');
    const featureReport = await call('/reports?start=2026-01-01&end=2026-02-28&farms=' + featureFarm, 'GET', undefined, token);
    assert.equal(featureReport.status, 200, JSON.stringify(featureReport.data));
    const monthly = featureReport.data.sheets.find((sheet: any) => sheet.name === 'MW-26');
    const dailyRows = monthly.rows.filter((row: any[]) => row[1] === 'Dated worker');
    const hourlyRows = monthly.rows.filter((row: any[]) => row[1] === 'Hourly JCB');
    assert.equal(dailyRows[0][monthly.rows[0].indexOf('Total Earned')].value, 300); assert.equal(dailyRows[1][monthly.rows[0].indexOf('Total Earned')].value, 325);
    assert.equal(hourlyRows[0][monthly.rows[0].indexOf('Total Earned')].value, 125); assert.equal(hourlyRows[1][monthly.rows[0].indexOf('Total Earned')].value, 210);
    assert.ok(monthly.notices.some((notice: string) => /300.*325.*01-02-2026/.test(notice)));
    assert.ok(featureReport.data.sheets.some((sheet: any) => sheet.name === 'Work Details'));
    assert.equal(rateAt(raised.data.worker, '2026-01-01').daily_wage, 300);
    assert.equal((await call('/attendance?date=01-02-2026&farm_id=' + featureFarm, 'GET', undefined, token)).data.attendance['2026-02-01'][featureFarm][hourly.id], 'H:3.5');
    assert.equal((await call('/reports?start=01-01-2026&end=28-02-2026&farms=' + featureFarm, 'GET', undefined, token)).status, 200);
    assert.equal((await call('/ai/transcribe', 'POST', { audio: 'invalid', mimeType: 'audio/webm', language: 'en-IN' }, token)).status, 400);
    assert.equal((await call('/ai/transcribe', 'POST', { audio: Buffer.alloc(120, 1).toString('base64'), mimeType: 'text/html', language: 'en-IN' }, token)).status, 400);
    if (mock) assert.equal((await call('/ai/transcribe', 'POST', { audio: Buffer.alloc(120, 1).toString('base64'), mimeType: 'audio/webm', language: 'kn-IN' }, token)).data.text, 'Test assistant response');
    assert.equal((await call('/attendance?date=2026-02-01&farm_id=' + featureFarm, 'DELETE', undefined, token)).data.count, 2);
    assert.ok((await call('/workers/changes', 'GET', undefined, token)).data.changes.some((change: any) => change.worker_id === hourly.id && change.kind === 'HOURS_DELETE' && change.before === '3.5'));
    // Creation grants are independent, explicit and revocable; legacy flags grant no access.
    const delegated = await call('/users', 'POST', { username: 'delegated-creator', password: 'delegated-password-12', permissions: { add_workers: true, add_farms: false, farm_ids: [] } }, token);
    assert.equal(delegated.status, 201, JSON.stringify(delegated.data));
    let delegatedToken = (await call('/auth/login', 'POST', { username: 'delegated-creator', password: 'delegated-password-12' })).data.token;
    assert.equal((await call('/farms', 'POST', { name: 'Not granted' }, delegatedToken)).status, 403);
    assert.equal((await call('/workers', 'POST', { name: 'Invalid gender', gender: 'invalid' }, delegatedToken)).status, 400);
    assert.equal((await call('/workers', 'POST', { name: 'Invalid gender', gender: {} }, delegatedToken)).status, 400);
    assert.equal((await call('/workers', 'POST', { name: 'Opening balance', loan_amount: 1 }, delegatedToken)).status, 201);
    assert.equal((await call('/workers', 'POST', { name: 'Opening payment', paid_amount: 1 }, delegatedToken)).status, 201);
    const delegatedWorker = await call('/workers', 'POST', { name: 'Delegated worker', gender: 'female', daily_wage: 500 }, delegatedToken);
    assert.equal(delegatedWorker.status, 201, JSON.stringify(delegatedWorker.data));
    const delegatedWorkerId = delegatedWorker.data.worker.id;
    assert.equal((await call('/workers', 'GET', undefined, token)).data.workers.find((w: any) => w.id === delegatedWorkerId).gender, 'female');
    assert.equal((await call('/workers/' + delegatedWorkerId, 'PUT', { gender: 'male', expected_updated_at: delegatedWorker.data.worker.updated_at }, delegatedToken)).status, 200);
    assert.equal((await call('/workers/' + delegatedWorkerId, 'DELETE', undefined, delegatedToken)).status, 403);
    assert.equal((await call('/workers/' + delegatedWorkerId, 'PUT', { gender: 'invalid' }, token)).status, 400);
    assert.equal((await call('/workers/' + delegatedWorkerId, 'PUT', { gender: 'prefer_not_to_say' }, token)).data.worker.gender, 'prefer_not_to_say');
    assert.equal((await call('/workers/' + delegatedWorkerId, 'PUT', { gender: null }, token)).data.worker.gender, null);
    assert.equal((await call('/users/' + delegated.data.user.id, 'PUT', { permissions: { add_workers: 'yes' } }, token)).status, 400);
    assert.equal((await call('/users/' + delegated.data.user.id, 'PUT', { permissions: { add_workers: false, add_farms: true, farm_ids: [] } }, token)).status, 200);
    assert.equal((await call('/workers', 'POST', { name: 'Stale grant' }, delegatedToken)).status, 401);
    delegatedToken = (await call('/auth/login', 'POST', { username: 'delegated-creator', password: 'delegated-password-12' })).data.token;
    assert.equal((await call('/workers', 'POST', { name: 'Revoked grant' }, delegatedToken)).status, 403);
    const delegatedFarm = await call('/farms', 'POST', { name: 'Delegated farm' }, delegatedToken);
    assert.equal(delegatedFarm.status, 201, JSON.stringify(delegatedFarm.data));
    const delegatedFarmId = delegatedFarm.data.farm.id;
    assert.deepEqual((await call('/farms', 'GET', undefined, delegatedToken)).data.farms.map((f: any) => f.id), [delegatedFarmId]);
    assert.deepEqual((await call('/auth/profile', 'GET', undefined, delegatedToken)).data.user.permissions.farm_ids, [delegatedFarmId]);
    assert.equal((await call('/attendance', 'POST', { date: '2026-11-29', farm_id: delegatedFarmId, records: { [delegatedWorkerId]: '1' } }, delegatedToken)).status, 200);
    assert.equal((await call('/farms/' + delegatedFarmId, 'PUT', { location: 'Assigned farm notes' }, delegatedToken)).status, 200);
    assert.equal((await call('/farms/' + delegatedFarmId, 'DELETE', undefined, delegatedToken)).status, 403);
    assert.equal((await call('/users/' + delegated.data.user.id, 'PUT', { permissions: { manage_workers: true, manage_farms: true, farm_ids: [] } }, token)).status, 200);
    delegatedToken = (await call('/auth/login', 'POST', { username: 'delegated-creator', password: 'delegated-password-12' })).data.token;
    assert.equal((await call('/farms', 'POST', { name: 'Legacy flag' }, delegatedToken)).status, 403);
    assert.equal((await call('/workers', 'POST', { name: 'Legacy flag' }, delegatedToken)).status, 403);
    assert.equal((await call('/auth/logout', 'POST', undefined, token)).status, 200);
    assert.equal((await call('/auth/profile', 'GET', undefined, token)).status, 401);
    console.log(`Smoke test passed using ${mock ? 'the Firestore REST test double' : 'the Firestore emulator'}.`);
  } finally {
    server.close();
    restoreFetch?.();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
