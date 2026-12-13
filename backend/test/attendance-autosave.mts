import assert from 'node:assert/strict';
import { AttendanceAutosave, type AttendanceSaveState } from '../../frontend/src/lib/attendanceAutosave.ts';
import { workerPendingUnits, workerAttendanceTotals } from '../../frontend/src/lib/attendanceTotals.ts';

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
let state!: AttendanceSaveState;
const requests: any[] = [];
const completions: Array<(result: { versions: Record<string, string> }) => void> = [];
const queue = new AttendanceAutosave({ a: '0' }, { a: 'v0' }, (records, expected) => {
  requests.push({ records, expected });
  return new Promise(resolve => completions.push(resolve));
}, next => { state = next; });
queue.set('a', '1'); await settle();
assert.equal(requests.length, 1);
queue.set('a', '0.5'); queue.set('b', '1');
assert.equal(state.records.a, '0.5'); assert.equal(state.records.b, '1');
assert.equal(requests.length, 1, 'A pending write must not block edits or race another save');
completions.shift()!({ versions: { a: 'v1' } }); await settle();
assert.deepEqual(requests[1], { records: { a: '0.5', b: '1' }, expected: { a: 'v1', b: null } });
assert(state.dirty);
completions.shift()!({ versions: { a: 'v2', b: 'v1' } }); await settle();
assert.equal(state.dirty, false); assert.equal(state.saving, false);
queue.set('a', '0.5'); await settle(); assert.equal(requests.length, 2, 'No-op selections must not write');

let attempts = 0;
const failed = new AttendanceAutosave({}, {}, async () => {
  attempts++;
  if (attempts === 1) throw new Error('Lost server response');
  throw Object.assign(new Error('Newer attendance exists'), { status: 409 });
}, next => { state = next; });
failed.set('worker', '1'); await settle();
assert(state.dirty && state.error && !state.conflict); assert.equal(state.records.worker, '1');
failed.set('worker', '0.5'); await settle(); assert.equal(attempts, 1, 'Failures must not silently resubmit');
failed.retry(); await settle(); assert(state.conflict && state.dirty);
failed.retry(); failed.set('worker', '0'); await settle(); assert.equal(attempts, 2, 'Conflicts require a reload, not an overwrite');

const stoppedRequests: any[] = [];
const stopped = new AttendanceAutosave({}, {}, async records => { stoppedRequests.push(records); return { versions: {} }; }, () => {});
stopped.set('worker', '1'); stopped.stop(); await settle(); assert.equal(stoppedRequests.length, 0);
const hourlyRequests: any[] = [];
const hourly = new AttendanceAutosave({}, {}, async records => { hourlyRequests.push(records); return { versions: { worker: 'v1' } }; }, next => { state = next; });
hourly.set('worker', 'H:1', 20); hourly.set('worker', 'H:1.5', 20);
await new Promise(resolve => setTimeout(resolve, 35));
assert.deepEqual(hourlyRequests, [{ worker: 'H:1.5' }]); assert.equal(state.dirty, false);

const history = JSON.stringify([
  { effective_from: '0001-01-01', daily_wage: 400, hourly_rate: 100, overtime_charge: 100, employment_type: 'daily' },
  { effective_from: '2026-11-20', daily_wage: 500, hourly_rate: 150, overtime_charge: 100, employment_type: 'daily' },
]);
const daily = { id: 'daily', paid_amount: 600, loan_amount: 900, wage_history: history };
const records = [{ worker_id: 'daily', date: '2026-11-20', status: '1' }, { worker_id: 'daily', date: '2026-11-19', status: '1' }];
assert.equal(workerAttendanceTotals([daily], records).daily.earned, 900);
assert.deepEqual(workerPendingUnits([daily], records).daily, { daysPending: 0.6, hoursPending: 0 });
assert.deepEqual(workerPendingUnits([{ ...daily, paid_amount: 0 }], records).daily, { daysPending: 2, hoursPending: 0 });
assert.deepEqual(workerPendingUnits([{ ...daily, paid_amount: 2000 }], records).daily, { daysPending: 0, hoursPending: 0 });
assert.equal(workerPendingUnits([{ ...daily, paid_amount: 100 }], [{ worker_id: 'daily', date: '2026-11-19', status: '0.5' }]).daily.daysPending, 0.25);
assert.equal(workerPendingUnits([{ ...daily, paid_amount: 450 }], [{ worker_id: 'daily', date: '2026-11-19', status: 'OT' }]).daily.daysPending, 0.1);
const hourWorker = { id: 'hour', paid_amount: 350, wage_history: history };
assert.deepEqual(workerPendingUnits([hourWorker], [{ worker_id: 'hour', date: '2026-11-20', status: 'H:2' }, { worker_id: 'hour', date: '2026-11-19', status: 'H:2' }]).hour, { daysPending: 0, hoursPending: 1 });
assert.deepEqual(workerPendingUnits([{ id: 'zero', daily_wage: 0 }], [{ worker_id: 'zero', status: '1' }]), {});
console.log('PASS: automatic versioned saves, rapid edits, no-op writes, lost replies, conflict protection, unmount cleanup, hourly typing and historical FIFO pending days/hours without loans.');
