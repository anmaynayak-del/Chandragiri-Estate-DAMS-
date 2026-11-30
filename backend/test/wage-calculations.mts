import assert from 'node:assert/strict';
import { importedRate, workerAttendanceTotals } from '../../frontend/src/lib/attendanceTotals.ts';
import { attendanceValue, validHoursStatus } from '../src/services/wages.ts';

const workers = [
  { id: 'normal', daily_wage: 500, overtime_charge: 80 },
  { id: 'zero', daily_wage: 0, overtime_charge: 0 },
  { id: 'no-overtime-pay', daily_wage: 500, overtime_charge: 0 },
  { id: 'legacy' },
];
const totals = workerAttendanceTotals(workers, [
  ...['1', '0.5', 'OT', '0'].map(status => ({ worker_id: 'normal', status })),
  ...['1', 'OT'].map(status => ({ worker_id: 'zero', status })),
  { worker_id: 'no-overtime-pay', status: 'OT' },
  { worker_id: 'legacy', status: 'OT' },
  { worker_id: 'deleted-worker', status: '1' },
]);
assert.deepEqual(totals.normal, { hoursWorked: 0, daysWorked: 2.5, earned: 1330 });
assert.deepEqual(totals.zero, { hoursWorked: 0, daysWorked: 2, earned: 0 });
assert.deepEqual(totals['no-overtime-pay'], { hoursWorked: 0, daysWorked: 1, earned: 500 });
assert.deepEqual(totals.legacy, { hoursWorked: 0, daysWorked: 1, earned: 580 });
assert.equal(totals['deleted-worker'], undefined);
assert.deepEqual(workerAttendanceTotals(workers, [{worker_id:'normal',status:'0'}]).normal, {hoursWorked:0,daysWorked:0,earned:0});
assert.equal(importedRate(0, 80), 0);
assert.equal(importedRate('0', 80), 0);
assert.equal(importedRate('', 80), 80);
assert.equal(importedRate(undefined, 500), 500);
console.log('PASS: full/half/overtime/absent totals, zero wages, zero overtime rates and legacy defaults.');

const history = JSON.stringify([
  { employment_type: 'daily', role: 'Field Worker', daily_wage: 300, hourly_rate: 0, overtime_charge: 50, effective_from: '0001-01-01' },
  { employment_type: 'daily', role: 'Field Worker', daily_wage: 325, hourly_rate: 0, overtime_charge: 60, effective_from: '2026-02-01' },
  { employment_type: 'daily', role: 'Field Worker', daily_wage: 350, hourly_rate: 0, overtime_charge: 70, effective_from: '2026-02-15' },
]);
const dated = { id: 'dated', daily_wage: 350, overtime_charge: 70, wage_history: history };
const datedTotals = workerAttendanceTotals([dated], [
  { worker_id: 'dated', date: '2026-01-31', status: 'OT' },
  { worker_id: 'dated', date: '2026-02-01', status: '0.5' },
  { worker_id: 'dated', date: '2026-02-15', status: 'OT' },
]);
assert.deepEqual(datedTotals.dated, { daysWorked: 2.5, hoursWorked: 0, earned: 932.5 });
assert.equal(attendanceValue(dated, { date: '2026-01-01', status: '1' }).base, 300);
for (const value of ['H:0', 'H:0.25', 'H:2.5', 'H:24']) assert.equal(validHoursStatus(value), true);
for (const value of ['H:-1', 'H:25', 'H:NaN', 'H:', 'H:1e2', 'H:2.555']) assert.equal(validHoursStatus(value), false);
assert.deepEqual(workerAttendanceTotals([{ id: 'hourly', employment_type: 'hourly', hourly_rate: 125 }], [{ worker_id: 'hourly', date: '2026-02-01', status: 'H:2.5' }]).hourly, { daysWorked: 0, hoursWorked: 2.5, earned: 312.5 });
console.log('PASS: month boundary, mid-month changes, historic overtime rates, fractional hours, and invalid hours.');
