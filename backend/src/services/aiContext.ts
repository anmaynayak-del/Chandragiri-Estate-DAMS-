import { db } from '../db/estate';
import type { AuthenticatedUser } from '../middleware/auth';
import { assignedFarmIds, hasEstateFinancialAccess } from './farmAccess';
import { attendanceValue, indiaToday, money, rateAt } from './wages';
import { isDate } from './dates';

const estateWords = /\b(estate|chandragiri|farm|farms|block|blocks|worker|workers|staff|attendance|present|absent|wage|wages|salary|salaries|earn|earned|earnings|overtime|payment|payments|paid|loan|loans|balance|balances|payout|payouts|hourly|daily rate)\b/i;
const financialWords = /\b(wage|wages|salary|salaries|earned|earnings|overtime|payment|payments|paid|loan|loans|balance|balances|payout|payouts)\b/i;
const shiftDay = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const MAX_ROWS = 200;
type ContextResult = { general?: boolean; clarification?: string; data?: Record<string, unknown> };

function previousQuestion(previous: string) {
  try {
    const turns = JSON.parse(previous || '[]');
    return Array.isArray(turns) ? String(turns.at(-1)?.user || '') : '';
  } catch { return ''; }
}

/** Fresh, question-specific reads. Never use conversation text as estate facts. */
export async function estateContext(prompt: string, user: AuthenticatedUser, previous = ''): Promise<ContextResult> {
  // Only inherit an estate subject for explicit short follow-up questions.
  const followup = /^(and\b|what about\b|how about\b|same\b|their\b|his\b|her\b)/i.test(prompt.trim());
  const subject = followup ? `${previousQuestion(previous)}\n${prompt}` : prompt;
  if (!estateWords.test(subject)) return { general: true };
  const allowed = assignedFarmIds(user);
  const financial = hasEstateFinancialAccess(user);
  const today = indiaToday();
  const summary = /\b(summarize|summarise|overview|summary)\b|\b(?:tell me about|describe)\s+(?:my |the |our )?(?:assigned )?estate\b/i.test(subject) && !financialWords.test(subject) && !/\battendance\b/i.test(subject);
  if (summary) {
    if (allowed) return { data: { today, data_scope: 'Assigned farms only. No estate-wide financial totals.', farm_count: allowed.length, farms: [...(await db.farm.findByIds(allowed)).values()].map(f => ({ name: f.name, archived: Boolean(f.archived_at) })) } };
    const [farms, workers, attendance, payments] = await Promise.all([
      db.farm.countAll(), db.worker.countAll(), db.attendanceRecord.countAll(), db.payment.countAll(),
    ]);
    return { data: { today, data_scope: 'Complete record counts, including archived records; attendance records are worker/farm/day entries, not unique people or days. No financial amounts were requested.', counts: { farms, workers, attendance_records: attendance, payments } } };
  }
  if (/\b(how many|count|number of)\s+(?:total\s+)?(?:workers|farms)\b/i.test(subject) && !/\b(present|absent|active|inactive|archived|attendance|worked|working|today|yesterday|month|on|from|between|at|in|for|\d{4})\b/i.test(subject.replace(/\bin (?:the |our |my )?estate\b/i, ''))) {
    const entity = /\bworkers\b/i.test(subject) ? 'workers' : 'farms';
    if (allowed && entity === 'workers') return { clarification: 'Please specify an attendance date to count workers within your assigned farms.' };
    const count = entity === 'workers' ? await db.worker.countAll() : allowed ? (await db.farm.findByIds(allowed)).size : await db.farm.countAll();
    return { data: { today, complete: true, entity, count, data_scope: 'Complete record count, including archived records. Farm counts respect assigned farms.' } };
  }
  const asksPayments = /\b(payment|payments|paid|loan|loans|balance|balances|payout|payouts)\b/i.test(subject);
  const asksAttendance = /\b(attendance|present|absent|worked|working|earn|earned|earnings|wage|wages|salary|salaries|overtime|hours|days worked)\b/i.test(subject);
  const asksRates = /\b(rate|rates|daily wage|hourly wage)\b/i.test(subject) && !/\b(earned|earnings|total|attendance)\b/i.test(subject);
  if (asksPayments && !financial) return { clarification: 'Payments and balances cover the whole estate and are unavailable to an account restricted to assigned farms. I can check attendance and earnings for your assigned farms instead.' };

  let start: string | undefined, end: string | undefined;
  const explicit = prompt.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  const dateText = explicit.length || /\b(today|yesterday|this month|last month)\b/i.test(prompt) ? prompt : subject;
  const dates = dateText.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  if (dates.length > 2 || dates.some(d => !isDate(d))) return { clarification: 'Use a valid date (YYYY-MM-DD), or a start and end date.' };
  if (dates.length) { start = dates[0]; end = dates[1] || start; }
  else if (/\byesterday\b/i.test(dateText)) start = end = shiftDay(today, -1);
  else if (/\btoday\b/i.test(dateText)) start = end = today;
  else if (/\b(this month|last month)\b/i.test(dateText)) {
    const base = /\blast month\b/i.test(dateText) ? shiftDay(today.slice(0, 7) + '-01', -1) : today;
    start = base.slice(0, 7) + '-01';
    end = /\blast month\b/i.test(dateText) ? base : today;
  }
  if (start && end && (end < start || (Date.parse(end) - Date.parse(start)) / 86400000 > 30)) return { clarification: 'Choose an inclusive date range of up to 31 days. Use Export Data for longer complete reports.' };
  const namedWorker = (text: string) => text.match(/\bworker\s+["“]([^"”]+)["”]/i)?.[1]
    || text.match(/\bfor\s+["“]([^"”]+)["”]/i)?.[1]
    || text.match(/\b(?:for|of)\s+([\p{L}][\p{L} .'-]*?)(?=\s+(?:on|from|between|today|yesterday|this|last|in|at)\b|[?\n]|$)/iu)?.[1]?.trim()
    || text.match(/\b(?:did|has)\s+([\p{L}][\p{L} .'-]*?)\s+(?:earn|earned|receive|received)\b/iu)?.[1]?.trim()
    || text.match(/\b(?:how much\s+)?([\p{L}][\p{L} .'-]*?)\s+(?:earn|earned)\b/iu)?.[1]?.trim()
    || text.match(/\b([\p{L}][\p{L} .'-]*?)['’]s\s+(?:attendance|wages|earnings|payments|balance)\b/iu)?.[1]?.trim()
    || text.match(/\b(?:is|was)\s+([\p{L}][\p{L} .'-]*?)\s+(?:present|absent)\b/iu)?.[1]?.trim();
  const workerCandidate = namedWorker(prompt) || (followup ? namedWorker(previousQuestion(previous)) : undefined);
  const workerName = !/\b(all workers|all staff|everyone)\b/i.test(prompt) && workerCandidate && !/^(all|the|each|every|our|my|workers|staff|farm|estate|today|yesterday|total|how|what)\b/i.test(workerCandidate) ? workerCandidate : undefined;
  const namedFarm = (text: string) => text.match(/\b(?:farm|block)\s+["“]([^"”]+)["”]/i)?.[1]
    || text.match(/\b(?:at|in)\s+(?:farm|block)\s+([\p{L}][\p{L} .'-]*?)(?=\s+(?:on|from|between|today|yesterday|this|last|for)\b|[?\n]|$)/iu)?.[1]?.trim();
  const farmName = /\ball farms\b/i.test(prompt) ? undefined : namedFarm(prompt) || (followup ? namedFarm(previousQuestion(previous)) : undefined);
  if (followup && !estateWords.test(prompt) && !/\b(today|yesterday|this month|last month|\d{4}-\d{2}-\d{2})\b/i.test(prompt) && !namedWorker(prompt) && !namedFarm(prompt)) return { clarification: 'Please specify the worker, farm or date for this follow-up so I do not reuse the wrong selection.' };
  let workerId: string | undefined, farmIds = allowed;
  if (asksPayments && farmName) return { clarification: 'Payments and loan balances belong to workers across the estate and are not allocated to a farm. Ask for the worker and date range without a farm filter, or ask for farm attendance/earnings.' };
  if (farmName) {
    const farms = await db.farm.findMatching({ name: farmName }, 2);
    if (farms.length !== 1 || allowed && !allowed.includes(farms[0].id)) return { clarification: 'That farm could not be uniquely selected within your access. Use its exact name in quotes, for example farm "General".' };
    farmIds = [farms[0].id];
  }
  if (workerName) {
    const workers = await db.worker.findMatching({ name: workerName }, 2);
    if (workers.length !== 1) return { clarification: 'That worker could not be uniquely selected. Use their exact name in quotes, for example worker "Asha". I will not substitute another worker.' };
    workerId = workers[0].id;
  }

  if (asksPayments && /\b(balance|balances|outstanding)\b/i.test(subject) && !start) {
    if (!workerId) return { clarification: 'Whose current balance should I check? Use their exact name, for example worker "Asha".' };
    const worker = await db.worker.findUniqueOrThrow({ where: { id: workerId } });
    return { data: { today, complete: true, data_scope: 'Current estate-wide worker balances, not period earnings or pending wages.', worker: worker.name, loan_balance: worker.loan_amount, paid_balance: worker.paid_amount } };
  }
  if ((asksAttendance && !asksRates || asksPayments) && !start) return { clarification: 'Which date or date range should I check? Use YYYY-MM-DD, today, yesterday, this month, or last month. I calculate complete totals for the selected period; I do not estimate them from recent records.' };

  if ((asksAttendance && !asksRates || asksPayments) && start && end) {
    if (farmIds && !farmIds.length) return { clarification: 'Your account has no assigned farms to query.' };
    const days = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
    if (days * (asksAttendance ? farmIds?.length || 1 : 0) + (asksPayments ? days : 0) > 64) return { clarification: 'Please select a specific farm or a shorter date range. This selection would require too many queries; Export Data supports larger reports.' };
    const attendance = [] as Awaited<ReturnType<typeof db.attendanceRecord.findMany>>;
    const payments = [] as Awaited<ReturnType<typeof db.payment.findMany>>;
    for (let day = start; day <= end; day = shiftDay(day, 1)) {
      if (asksAttendance) {
        for (const farmId of farmIds || [undefined]) {
          const remaining = MAX_ROWS - attendance.length;
          const rows = await db.attendanceRecord.findMatching({ date: day, ...(farmId ? { farm_id: farmId } : {}), ...(workerId ? { worker_id: workerId } : {}) }, remaining + 1);
          if (rows.length > remaining) return { clarification: 'This selection exceeds the 200-record AI calculation limit. Choose a smaller date range, an exact worker, or a farm; Export Data provides complete larger reports. No partial total has been calculated.' };
          attendance.push(...rows);
        }
      }
      if (asksPayments) {
        const remaining = MAX_ROWS - payments.length;
        const rows = await db.payment.findMatching({ date: day, ...(workerId ? { worker_id: workerId } : {}) }, remaining + 1);
        if (rows.length > remaining) return { clarification: 'This selection exceeds the 200-payment AI calculation limit. Choose a smaller date range or worker, or use Export Data. No partial total has been calculated.' };
        payments.push(...rows);
      }
    }
    const ids = [...new Set([...attendance, ...payments].map(r => r.worker_id))];
    const workers = await db.worker.findByIds(ids);
    if (ids.some(id => !workers.has(id))) return { clarification: 'Some selected records reference missing workers. I cannot calculate reliable earnings; ask the administrator to review these records.' };
    const farms = await db.farm.findByIds([...new Set(attendance.map(r => r.farm_id))]);
    const values = attendance.map(r => attendanceValue(workers.get(r.worker_id)!, r));
    const totals = {
      attendance_records: attendance.length,
      days_worked: money(values.reduce((n, v) => n + v.days, 0)),
      hours_worked: money(values.reduce((n, v) => n + v.hours, 0)),
      earned: money(values.reduce((n, v) => n + v.base + v.overtime, 0)),
      overtime_pay: money(values.reduce((n, v) => n + v.overtime, 0)),
      present_records: values.filter(v => v.days > 0 || v.hours > 0).length,
      absent_records: values.filter(v => v.days === 0 && v.hours === 0).length,
      unique_present_workers: new Set(attendance.filter((_r, i) => values[i].days > 0 || values[i].hours > 0).map(r => r.worker_id)).size,
      unique_absent_workers: new Set(attendance.filter((_r, i) => values[i].days === 0 && values[i].hours === 0).map(r => r.worker_id)).size,
      wage_payments: money(payments.filter(r => r.type === 'wage').reduce((n, r) => n + r.amount, 0)),
      loan_advances: money(payments.filter(r => r.type === 'advance_loan').reduce((n, r) => n + r.amount, 0)),
      loan_settlements: money(payments.filter(r => r.type === 'settlement').reduce((n, r) => n + r.amount, 0)),
    };
    return { data: { today, start, end, complete: true, selection: { worker: workerName || 'All matching workers', farms: farmName || (farmIds ? 'Assigned farms' : 'All farms') }, attendance_requested: asksAttendance, payments_requested: asksPayments,
      data_scope: 'Complete matching records for the inclusive date range, selected worker and permitted farms. Totals calculated by the server using historical wage rates. Days and hours are separate. Present/absent records count worker/farm/day entries; unique worker counts count people with at least one matching status and may overlap across dates/farms. Unrecorded attendance is unknown, not absent. Unrequested categories are unavailable, not zero. Period wage payments are not current balances; never subtract estate-wide balances from scoped earnings.',
      totals, workers: [...workers.values()].map(w => ({ id: w.id, name: w.name })),
      attendance_details: attendance.slice(0, 30).map(r => ({ date: r.date, worker: workers.get(r.worker_id)!.name, farm: farms.get(r.farm_id)?.name, status: r.status })),
      payment_details: payments.slice(0, 30).map(r => ({ date: r.date, worker: workers.get(r.worker_id)!.name, type: r.type, amount: r.amount })), detail_rows_truncated: attendance.length > 30 || payments.length > 30 } };
  }

  if (/\b(farm|farms|block|blocks)\b/i.test(subject) && !/\b(worker|workers|staff)\b/i.test(subject)) {
    const farms = farmIds ? [...(await db.farm.findByIds(farmIds.slice(0, 21))).values()] : await db.farm.findMatching({}, 21);
    return { data: { today, farms: farms.slice(0, 20).map(f => ({ name: f.name, location: f.location, archived: Boolean(f.archived_at) })), complete: farms.length <= 20, data_scope: 'Permitted farms only; at most 20 displayed. Do not infer missing farms or totals from a truncated list.' } };
  }
  if (/\b(worker|workers|staff|rate|rates)\b/i.test(subject)) {
    if (allowed) return { clarification: 'Please give an attendance date and optionally an exact worker name so I can check workers within your assigned farms.' };
    const workers = workerId ? [...(await db.worker.findByIds([workerId])).values()] : await db.worker.findMatching({}, 21);
    return { data: { today, rate_date: start || today, workers: workers.slice(0, 20).map(w => ({ name: w.name, active: w.is_active, archived: Boolean(w.archived_at), ...rateAt(w, start || today) })), complete: workers.length <= 20, data_scope: 'Worker details with rates effective on rate_date, not earnings. At most 20 displayed; a truncated list is not a complete worker count.' } };
  }
  return { clarification: 'Please specify whether you need an estate overview, farms, worker rates, attendance, earnings or payments. For attendance and financial totals, include a date or date range and use exact quoted worker/farm names when needed.' };
}
