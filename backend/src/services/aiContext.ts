import type { AttendanceRecord, Farm, Payment, Worker } from '@prisma/client';
import { db } from '../db/estate';
import type { AuthenticatedUser } from '../middleware/auth';
import { assignedFarmIds, hasEstateFinancialAccess } from './farmAccess';
import { attendanceStatusLabel, attendanceValue, indiaToday, money, rateAt, validHoursStatus, wageHistory, workerPendingUnits } from './wages';
import { readQuestion, shiftDay, type DateRange, type Selection } from './aiQuestion';
import { isDate } from './dates';
import { attendanceMetrics, type BalanceMetric, type PeriodMetric } from './aiMetrics';

const MAX_PERIOD_ROWS = 1200;
const MAX_DAY_ROWS = 200;
const MAX_BALANCE_ROWS = 5000;
const MAX_NAMES = 300;
const MAX_DETAILS = 25;
const outsideAccess = 'Payments and balances cover the whole estate and are unavailable to an account restricted to assigned farms. I can check attendance and earnings for your assigned farms.';
const narrow = 'This selection exceeds the AI record or query limit. Choose a smaller period, an exact worker or a farm, or use Export Data. No partial total was calculated.';
const clarification = (message: string) => ({ clarification: message, data: undefined });
const transactionMetrics = new Set<PeriodMetric>(['wage_payments', 'loan_advances', 'loan_settlements', 'wage_and_advance_outflow']);
const financial = (selection: Selection) => ['pending', 'loan-balance', 'payments', 'summary', 'opening', 'financial-list'].includes(selection.intent) ||
  Boolean(selection.balances?.length || selection.historicalBalances?.length || selection.metrics?.some(metric => transactionMetrics.has(metric)));
const normalizedName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function closeName(left: string, right: string) {
  const [short, long] = [left, right].sort((a, b) => a.length - b.length);
  if (short.length < 5 || long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.length === long.length
    ? short.slice(i + 1) === long.slice(i + 1) || short[i] === long[i + 1] && short[i + 1] === long[i] && short.slice(i + 2) === long.slice(i + 2)
    : short.slice(i) === long.slice(i + 1);
}

function matchName<T extends { name: string }>(requested: string, rows: T[]) {
  const key = normalizedName(requested);
  const exact = rows.filter(row => normalizedName(row.name) === key);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  if (key.length < 3) return;
  const approximate = rows.filter(row => {
    const name = normalizedName(row.name);
    return name.split(' ').some(part => part.startsWith(key)) || name.startsWith(key) || closeName(key, name);
  });
  return approximate.length === 1 ? approximate[0] : undefined;
}

async function namedRecord<T extends { name: string }>(
  name: string, find: (filter: Record<string, string>, limit: number) => Promise<T[]>,
) {
  // Almost all exact requests stay on the indexed path. A normalized or fuzzy
  // fallback checks a complete bounded directory and returns no candidate on a tie.
  const exact = await find({ name }, 2);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const rows = await find({}, MAX_NAMES + 1);
  return rows.length <= MAX_NAMES ? matchName(name, rows) : undefined;
}

type Dated = { date: string; id: string };
type DateRecords<T> = {
  findMatching: (fields: Record<string, string>, limit: number) => Promise<T[]>;
  findDateRange: (start: string, end: string, limit: number) => Promise<T[]>;
};

async function periodRows<T extends Dated>(store: DateRecords<T>, range: DateRange | undefined,
  workerId: string | undefined, farms: string[] | undefined, limit: number, queryBudget = 32): Promise<T[] | undefined> {
  const worker = workerId ? { worker_id: workerId } : {} as Record<string, string>;
  const filters = farms ? [...new Set(farms)].map(farm_id => ({ ...worker, farm_id })) : [worker];
  if (filters.length > 24) return undefined;
  if (range && !workerId && farms === undefined) return store.findDateRange(range.start, range.end, limit + 1);
  const days = range ? (Date.parse(range.end) - Date.parse(range.start)) / 86_400_000 + 1 : 0;
  const rows: T[] = [];
  // Equality filters can use automatic index merging. For longer scoped ranges,
  // bound the worker/farm history before filtering it, never the whole estate.
  for (const filter of filters) {
    if (range && days * filters.length <= queryBudget) {
      for (let day = range.start; day <= range.end; day = shiftDay(day, 1)) {
        rows.push(...await store.findMatching({ ...filter, date: day }, limit - rows.length + 1));
        if (rows.length > limit) return undefined;
      }
    } else {
      const group = await store.findMatching(filter, limit - rows.length + 1);
      if (group.length + rows.length > limit) return undefined;
      rows.push(...group);
    }
  }
  return range ? rows.filter(row => row.date >= range.start && row.date <= range.end) : rows;
}

function trustedRate(worker: Worker, date: string) {
  const history = wageHistory(worker);
  if (history.some((row, i) => !isDate(row.effective_from) || i > 0 && row.effective_from <= history[i - 1].effective_from)) {
    throw new Error('Worker wage history is damaged.');
  }
  const rate = rateAt(worker, date);
  if (!['daily', 'hourly'].includes(rate.employment_type) ||
    [rate.daily_wage, rate.hourly_rate, rate.overtime_charge].some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error('Worker wage rate is damaged.');
  }
  return rate;
}

function verifiedWork(record: AttendanceRecord, worker: Worker) {
  if (!isDate(record.date) || !['0', '0.5', '1', 'OT'].includes(record.status) && !validHoursStatus(record.status)) {
    throw new Error('An attendance record has an invalid date or status.');
  }
  trustedRate(worker, record.date);
  const result = attendanceValue(worker, record);
  if (record.status !== '0' && (record.status.startsWith('H:') !== (result.rate.employment_type === 'hourly'))) {
    throw new Error('Saved attendance conflicts with the worker’s effective work type.');
  }
  return result;
}

function balances(workers: Worker[], records: AttendanceRecord[], includeUnits = false) {
  if (new Set(records.map(row => JSON.stringify([row.date, row.farm_id, row.worker_id]))).size !== records.length) {
    throw new Error('Duplicate worker, farm and date attendance records require review.');
  }
  const byId = new Map(workers.map(worker => [worker.id, worker]));
  const earned = new Map<string, number>();
  for (const record of records) {
    const worker = byId.get(record.worker_id);
    if (!worker) throw new Error('An attendance record references a missing worker.');
    const value = verifiedWork(record, worker);
    earned.set(worker.id, money((earned.get(worker.id) || 0) + value.base + value.overtime));
  }
  const units = includeUnits ? workerPendingUnits(workers, records) : {};
  return workers.map(worker => {
    if (![worker.paid_amount, worker.loan_amount].every(Number.isFinite)) throw new Error('A worker balance is invalid.');
    const wage = earned.get(worker.id) || 0;
    return { worker: worker.name, id: worker.id, archived: Boolean(worker.archived_at), earned: wage, paid: money(worker.paid_amount), loan: money(worker.loan_amount),
      pending_wages: money(Math.max(0, wage - worker.paid_amount)), pending_days: units[worker.id]?.daysPending || 0, pending_hours: units[worker.id]?.hoursPending || 0 };
  });
}

function currentLoan(worker: Worker) {
  if (!Number.isFinite(worker.loan_amount)) throw new Error('The recorded loan balance is invalid.');
  return money(worker.loan_amount);
}

async function currentWorkers(worker?: Worker, withWages = false) {
  const [workers, records] = await Promise.all([
    worker ? Promise.resolve([worker]) : db.worker.findMatching({}, MAX_BALANCE_ROWS + 1),
    withWages ? periodRows(db.attendanceRecord, undefined, worker?.id, undefined, MAX_BALANCE_ROWS) : Promise.resolve([]),
  ]);
  return workers.length <= MAX_BALANCE_ROWS && records && records.length <= MAX_BALANCE_ROWS ? { workers, records } : undefined;
}

const paymentTypes = { wage: 'Wage payment', advance_loan: 'Advance loan', settlement: 'Loan repayment' };
const statusBucket = (row: AttendanceRecord) => row.status === '0' ? 'absent'
  : row.status === '0.5' ? 'half day' : row.status.startsWith('H:') ? (Number(row.status.slice(2)) ? 'hourly' : 'zero hours') : 'full day';
const sum = <T>(rows: T[], value: (row: T) => number) => money(rows.reduce((total, row) => total + value(row), 0));

function periodFacts(attendance: AttendanceRecord[], payments: Payment[], workers: Map<string, Worker>, farms: Map<string, Farm>) {
  if ([...attendance, ...payments].some(row => !workers.has(row.worker_id)) || attendance.some(row => !farms.has(row.farm_id))) {
    throw new Error('A matching record points to a missing worker or farm.');
  }
  if (payments.some(row => !Object.hasOwn(paymentTypes, row.type) || !isDate(row.date) || !Number.isFinite(row.amount) || row.amount <= 0)) {
    throw new Error('A matching payment has an invalid type, date or amount.');
  }
  const uniqueRecords = new Set(attendance.map(row => JSON.stringify([row.date, row.farm_id, row.worker_id])));
  if (uniqueRecords.size !== attendance.length) throw new Error('Duplicate worker, farm and date attendance records require review.');
  const items = attendance.map(row => ({
    row, status: statusBucket(row), value: verifiedWork(row, workers.get(row.worker_id)!),
  }));
  const present = items.filter(item => item.status !== 'absent' && item.status !== 'zero hours');
  const absent = items.filter(item => item.status === 'absent');
  const farmSets = new Map<string, Set<string>>();
  for (const { row } of present) {
    const visited = farmSets.get(row.worker_id) || new Set<string>();
    visited.add(row.farm_id);
    farmSets.set(row.worker_id, visited);
  }
  return {
    totals: {
      attendance_records: items.length, distinct_recorded_workers: new Set(attendance.map(row => row.worker_id)).size, days_worked: sum(items, item => item.value.days), hours_worked: sum(items, item => item.value.hours),
      earned: sum(items, item => item.value.base + item.value.overtime), overtime_pay: sum(items, item => item.value.overtime),
      present_records: present.length, absent_records: absent.length,
      full_day_records: items.filter(item => item.status === 'full day').length,
      overtime_records: items.filter(item => item.row.status === 'OT').length,
      unique_present_workers: farmSets.size, unique_absent_workers: new Set(absent.map(item => item.row.worker_id)).size,
      half_day_records: items.filter(item => item.status === 'half day').length,
      hourly_records: items.filter(item => item.status === 'hourly').length,
      zero_hour_records: items.filter(item => item.status === 'zero hours').length,
      multi_farm_workers: [...farmSets.values()].filter(visited => visited.size > 1).length,
      payment_records: payments.length, wage_payments: sum(payments.filter(row => row.type === 'wage'), row => row.amount),
      wage_and_advance_outflow: sum(payments.filter(row => row.type !== 'settlement'), row => row.amount),
      loan_advances: sum(payments.filter(row => row.type === 'advance_loan'), row => row.amount),
      loan_settlements: sum(payments.filter(row => row.type === 'settlement'), row => row.amount),
    },
    attendance_details: items.map(({ row, value, status }) => ({
      date: row.date, worker: workers.get(row.worker_id)!.name, worker_id: row.worker_id, farm: farms.get(row.farm_id)!.name,
      status, label: attendanceStatusLabel(row.status), overtime: row.status === 'OT', across_farms: (farmSets.get(row.worker_id)?.size || 0) > 1,
      earned: money(value.base + value.overtime),
      ...(status === 'absent' ? {} : { rate: value.rate }),
    })),
    payment_details: payments.map(row => ({
      date: row.date, worker: workers.get(row.worker_id)!.name, type: paymentTypes[row.type as keyof typeof paymentTypes], amount: row.amount,
    })),
  };
}

function previousSelection(previous: string): Selection | undefined {
  // Only the server-written selection from the immediately preceding turn is
  // reusable. Older stored turns have no verified selection.
  const turns = JSON.parse(previous || '[]') as Array<{ selection?: Selection }>;
  return Array.isArray(turns) ? turns.at(-1)?.selection : undefined;
}

export async function estateContext(prompt: string, user: AuthenticatedUser, previous = '', today = indiaToday()) {
  const question = readQuestion(prompt, today, previousSelection(previous));
  if ('general' in question) return { general: true as const, data: undefined };
  if ('clarification' in question) return clarification(question.clarification);
  const { selection, detail, combinedPending } = question;
  const assigned = assignedFarmIds(user);
  let farmIds = assigned;
  const { intent, range, directory, financialList, metrics } = selection;
  if (financial(selection) && !hasEstateFinancialAccess(user)) return clarification(outsideAccess);
  if (financial(selection) && selection.farm) return clarification('Worker payments and balances are not allocated to farms. For a farm, ask for labour earnings or attendance.');
  if (intent === 'opening') return clarification('The current worker balance and retained payments cannot establish an opening balance. Opening values, manual edits and removed payments are not a complete dated ledger.');
  if (range && (range.start !== today || range.end !== today) && ['pending', 'loan-balance', 'financial-list'].includes(intent)) return clarification('Only the current balance can be verified. For those dates, ask for earned wages or recorded payments.');
  if (range && ['overview', 'farms', 'farm-count', 'worker-count', 'worker-list'].includes(intent) &&
      (range.start !== today || range.end !== today)) return clarification('Directory counts and estate overviews are current records. For a date range, ask for attendance, earnings or payments.');
  const finish = <T>(data: T) => ({ data, selection });
  if (selection.farm) {
    const farm = assigned ? matchName(selection.farm, [...(await db.farm.findByIds(assigned)).values()])
      : await namedRecord(selection.farm, (where, limit) => db.farm.findMatching(where, limit));
    if (!farm) return clarification('That farm could not be uniquely selected within your access. Please use its exact name in quotes.');
    farmIds = [farm.id];
    selection.farm = farm.name;
  }
  if (intent === 'overview' && selection.farm) return clarification('Ask for the farm directory entry, or give a date for farm attendance or earnings.');
  if (intent === 'overview' && !assigned) {
    const [farms, workers, attendance_records, payments] = await Promise.all([
      db.farm.countAll(), db.worker.countAll(), db.attendanceRecord.countAll(), db.payment.countAll(),
    ]);
    return finish({ kind: 'overview' as const, counts: { farms, workers, attendance_records, payments } });
  }
  if (intent === 'farm-count' || intent === 'farms' || intent === 'overview') {
    if (intent === 'farm-count' && !farmIds) return finish({ kind: 'count' as const, label: 'farm', count: await db.farm.countAll() });
    const rows = farmIds ? [...(await db.farm.findByIds(farmIds)).values()] : await db.farm.findMatching({}, MAX_DETAILS + 1);
    if (intent === 'farm-count') return finish({ kind: 'count' as const, label: 'farm', count: rows.length });
    return finish({ kind: 'farms' as const, rows: rows.slice(0, MAX_DETAILS).map(farm => ({ name: farm.name, location: farm.location, archived: Boolean(farm.archived_at) })), complete: rows.length <= MAX_DETAILS });
  }
  if (intent === 'worker-list' || intent === 'worker-count') {
    if (assigned || farmIds) return clarification('Please specify an attendance date to count or list workers within permitted farms.');
    if (selection.worker) return clarification('Ask for a directory count or list across workers, or ask about a single named worker.');
    if (!directory?.list && !directory?.status && !directory?.workType) {
      return finish({ kind: 'count' as const, label: 'worker', count: await db.worker.countAll() });
    }
    const roster = await currentWorkers();
    if (!roster) return clarification(narrow);
    const matched = roster.workers.filter(row => {
      const status = row.archived_at ? 'archived' : row.is_active === false ? 'inactive' : 'active';
      return (!directory?.status || status === directory.status) &&
        (!directory?.workType || trustedRate(row, today).employment_type === directory.workType);
    });
    return finish({ kind: 'directory' as const, today, directory, count: matched.length,
      rows: directory?.list ? matched.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).slice(0, MAX_DETAILS)
        .map(row => ({ name: row.name, archived: Boolean(row.archived_at) })) : [] });
  }

  if (assigned && ['rates', 'rate-history'].includes(intent)) return clarification('Please ask for attendance or earnings on a date within your assigned farms.');
  if (farmIds?.length === 0) return clarification('Your account has no assigned farms to query.');
  let worker: Worker | undefined;
  if (selection.worker) {
    worker = await namedRecord(selection.worker, (where, limit) => db.worker.findMatching(where, limit));
    if (!worker) return clarification('That worker could not be uniquely selected within your access. Please use the exact name in quotes.');
    selection.worker = worker.name;
  }
  if (intent === 'rates' || intent === 'rate-history') {
    if (selection.farm) return clarification('Rates belong to workers. For a farm’s labour costs, ask for earned wages and give the dates.');
    if (intent === 'rate-history') {
      if (!worker) return clarification('Which worker’s rate and work-type history should I check?');
      const entries = wageHistory(worker);
      for (const entry of entries) trustedRate(worker, entry.effective_from);
      const through = range?.end || today;
      const recorded = entries.filter(entry => entry.effective_from <= through && (!range || entry.effective_from >= range.start));
      return finish({ kind: 'rate-history' as const, name: worker.name, archived: Boolean(worker.archived_at),
        current: trustedRate(worker, range?.start || today), asOf: range?.start || today,
        entries: recorded.slice(0, MAX_DETAILS), complete: recorded.length <= MAX_DETAILS });
    }
    if (range && range.start !== range.end) return clarification('Give a single date for an effective wage rate, or ask for wage rate history across the period.');
    const date = range?.start || today;
    const rows = worker ? [worker] : await db.worker.findMatching({}, MAX_DETAILS + 1);
    const selected = /\barchived\b/i.test(detail) ? rows.filter(row => row.archived_at) : rows;
    if (!worker && selected.length !== rows.length && rows.length > MAX_DETAILS) return clarification('Name the archived worker to check their historical rates. The directory exceeds the AI list limit.');
    return finish({ kind: 'rates' as const, date, workers: selected.slice(0, MAX_DETAILS).map(row => ({ name: row.name, archived: Boolean(row.archived_at), active: row.is_active, ...trustedRate(row, date) })), complete: rows.length <= MAX_DETAILS });
  }

  if (intent === 'loan-balance') {
    if (!worker) return clarification('Whose current loan balance should I check?');
    return finish({ kind: 'loan' as const, worker: worker.name, loan_balance: currentLoan(worker), today });
  }
  if (intent === 'financial-list' && financialList) {
    if (worker) return clarification('Ask to rank the worker directory, or request a balance for one named worker.');
    const { metric, match, order, limit, countOnly } = financialList;
    const current = await currentWorkers(undefined, metric === 'pending_wages');
    if (!current) return clarification(narrow);
    const rows = (metric === 'pending_wages' ? balances(current.workers, current.records).map(row => ({ ...row, amount: row.pending_wages }))
      : current.workers.map(row => ({ id: row.id, worker: row.name, archived: Boolean(row.archived_at), amount: currentLoan(row) })))
      .filter(row => match === 'zero' ? row.amount === 0 : row.amount > 0);
    rows.sort((a, b) => (order ? (order === 'highest' ? b.amount - a.amount : a.amount - b.amount) : 0) ||
      a.worker.localeCompare(b.worker) || a.id.localeCompare(b.id));
    const requested = limit || rows.length;
    return finish({ kind: 'financial-list' as const, today, financialList, count: rows.length, requested: Math.min(requested, rows.length),
      rows: countOnly ? [] : rows.slice(0, Math.min(requested, MAX_DETAILS)) });
  }
  if (intent === 'pending' || intent === 'summary' && !range) {
    if (intent === 'summary' && !worker) return clarification('Name the worker for a financial summary, or specify an inclusive date range.');
    const total = !worker || combinedPending;
    const current = await currentWorkers(total ? undefined : worker, true);
    if (!current) return clarification(narrow);
    const rows = balances(current.workers, current.records, true);
    return finish({ kind: 'pending' as const, today, complete: true, estateWide: total,
      totals: { earned: sum(rows, row => row.earned), paid: sum(rows, row => row.paid), pending_wages: sum(rows, row => row.pending_wages),
        workers_with_pending_wages: rows.filter(row => row.pending_wages > 0).length,
        pending_days: sum(rows, row => row.pending_days), pending_hours: sum(rows, row => row.pending_hours) },
      selected_worker: rows.find(row => row.id === worker?.id) });
  }

  const wantsAttendance = intent === 'attendance' || intent === 'earnings' || intent === 'summary' ||
    Boolean(metrics?.some(metric => Object.hasOwn(attendanceMetrics, metric) || ['earned', 'overtime_pay', 'attendance_records', 'days_worked'].includes(metric)));
  const wantsPayments = intent === 'payments' || intent === 'summary' || Boolean(metrics?.some(metric => transactionMetrics.has(metric)));
  const allTime = /\b(?:all time|ever|all recorded|already paid|lifetime)\b/i.test(detail);
  const namedHistory = worker && (wantsPayments || /\b(?:worked|earned|attendance history)\b/i.test(detail));
  if (!range && ((!allTime && !namedHistory && intent !== 'metrics') || assigned)) {
    return clarification('Which date or date range should I check? Try today, last month, February 2024, or DD-MM-YYYY dates.');
  }
  const limit = range && range.start === range.end ? MAX_DAY_ROWS : MAX_PERIOD_ROWS;
  const queryBudget = wantsAttendance && wantsPayments ? 16 : 32;
  const [attendance, payments] = await Promise.all([
    wantsAttendance ? periodRows(db.attendanceRecord, range, worker?.id, farmIds, limit, queryBudget) : Promise.resolve([]),
    wantsPayments ? periodRows(db.payment, range, worker?.id, undefined, limit, queryBudget) : Promise.resolve([]),
  ]);
  if (!attendance || !payments || attendance.length > limit || payments.length > limit) return clarification(range?.start === range?.end && range ? 'This selection exceeds the 200-record daily limit. ' + narrow : narrow);
  if (assigned && worker && !attendance.length) {
    // A name can be disclosed only if there is a permitted attendance link.
    const links = await Promise.all([...new Set(farmIds)].map(farm_id => db.attendanceRecord.findMatching({ farm_id, worker_id: worker!.id }, 1)));
    if (!links.some(rows => rows.length)) return clarification('No matching worker attendance could be verified within your access.');
  }
  const [workers, farms] = await Promise.all([
    db.worker.findByIds([...attendance, ...payments].map(row => row.worker_id)),
    db.farm.findByIds(attendance.map(row => row.farm_id)),
  ]);
  const sort = (a: Dated, b: Dated) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
  if (worker) workers.set(worker.id, worker);
  const result = periodFacts(attendance.sort(sort), payments.sort(sort), workers, farms);
  const currentValues: Partial<Record<BalanceMetric, number>> = {};
  if (selection.balances?.length) {
    const wantsPending = selection.balances.includes('pending_wages');
    const current = await currentWorkers(worker, wantsPending);
    if (!current) return clarification(narrow);
    if (wantsPending) currentValues.pending_wages = sum(balances(current.workers, current.records), row => row.pending_wages);
    if (selection.balances.includes('loan')) currentValues.loan = sum(current.workers, currentLoan);
  }
  return finish({ kind: 'period' as const, intent, range, worker: worker?.name, archived: Boolean(worker?.archived_at),
    complete: true, scope: selection.farm || (assigned ? 'Assigned farms' : 'All farms'), detail, ...result,
    attendance_requested: wantsAttendance, payments_requested: wantsPayments, metrics, today, currentValues, historicalBalances: selection.historicalBalances });
}
