export type WageRate = { employment_type: string; role: string; daily_wage: number; hourly_rate: number; overtime_charge: number };
export type WageHistoryEntry = WageRate & { effective_from: string; recorded_at: number; changed_by: string };
export type WageWorker = { daily_wage?: number | null; hourly_rate?: number | null; overtime_charge?: number | null; employment_type?: string | null; role?: string; wage_history?: string | null };
export const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function currentRate(worker: WageWorker): WageRate {
  return { employment_type: worker.employment_type || 'daily', role: worker.role || 'Field Worker', daily_wage: Number(worker.daily_wage ?? 500), hourly_rate: Number(worker.hourly_rate ?? 0), overtime_charge: Number(worker.overtime_charge ?? 80) };
}
export function wageHistory(worker: WageWorker): WageHistoryEntry[] {
  if (!worker.wage_history) return [];
  const entries = JSON.parse(worker.wage_history) as WageHistoryEntry[];
  if (!Array.isArray(entries) || !entries.length) throw new Error('Worker wage history is damaged. Contact the administrator.');
  return entries;
}
export function rateAt(worker: WageWorker, date: string): WageRate {
  const history = wageHistory(worker);
  for (let index = history.length - 1; index >= 0; index--) if (history[index].effective_from <= date) return history[index];
  return history[0] || currentRate(worker);
}
export function hoursFromStatus(status: string) { return status.startsWith('H:') ? Number(status.slice(2)) : 0; }
export function validHoursStatus(status: string) { return /^H:(?:\d{1,2})(?:\.\d{1,2})?$/.test(status) && hoursFromStatus(status) >= 0 && hoursFromStatus(status) <= 24; }
export function attendanceStatusLabel(status?: string | null) {
  if (status === null || status === undefined) return 'No record';
  if (status.startsWith('H:')) return `${hoursFromStatus(status)} hours`;
  return ({ '1': 'Full Day', '0.5': 'Half Day', OT: 'Overtime', '0': 'Absent' } as Record<string, string>)[status] || status;
}
export function attendanceValue(worker: WageWorker, record: { date?: string; status: string }) {
  const rate = rateAt(worker, record.date || '9999-12-31');
  const hours = hoursFromStatus(record.status);
  const days = record.status === '1' || record.status === 'OT' ? 1 : record.status === '0.5' ? 0.5 : 0;
  const overtime = record.status === 'OT' ? rate.overtime_charge : 0;
  return { days, hours, overtime, base: money(record.status.startsWith('H:') ? hours * rate.hourly_rate : days * rate.daily_wage), rate };
}
export function rateDescription(rate: WageRate) {
  return `${rate.employment_type === 'hourly' ? `Hourly INR ${rate.hourly_rate}/hour` : `Daily INR ${rate.daily_wage}/day; overtime INR ${rate.overtime_charge}`} (${rate.role})`;
}
export function indiaToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
export class WorkerInputError extends Error {}

type PendingAttendance = { worker_id: string; status: string; date?: string; created_at?: number; id?: string };

// Allocate paid wages to the oldest earnings, using each work date's historical
// wage. Loans do not participate. Daily and hourly work remain separate units.
export function workerPendingUnits(workers: (WageWorker & { id: string; paid_amount?: number | null })[], records: PendingAttendance[]) {
  const byId = new Map(workers.map((worker) => [worker.id, worker]));
  const paid = new Map(workers.map((worker) => [worker.id, Math.max(0, Math.round((Number(worker.paid_amount) || 0) * 100))]));
  const totals: Record<string, { daysPending: number; hoursPending: number }> = {};
  for (const record of [...records].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.created_at || 0) - (b.created_at || 0) || (a.id || '').localeCompare(b.id || '') || a.worker_id.localeCompare(b.worker_id))) {
    const worker = byId.get(record.worker_id);
    if (!worker) continue;
    const value = attendanceValue(worker, record);
    const cents = Math.round((value.base + value.overtime) * 100);
    if (cents <= 0) continue;
    const covered = Math.min(paid.get(worker.id) || 0, cents);
    paid.set(worker.id, (paid.get(worker.id) || 0) - covered);
    const fraction = (cents - covered) / cents;
    const total = totals[worker.id] ||= { daysPending: 0, hoursPending: 0 };
    total.daysPending += value.days * fraction;
    total.hoursPending += value.hours * fraction;
  }
  for (const total of Object.values(totals)) { total.daysPending = money(total.daysPending); total.hoursPending = money(total.hoursPending); }
  return totals;
}
