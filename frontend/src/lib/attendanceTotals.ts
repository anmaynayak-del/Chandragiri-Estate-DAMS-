import { attendanceValue, money, type WageWorker as WageFields } from '../../../backend/src/services/wages';
type WageWorker = WageFields & { id: string };
type AttendanceEntry = { worker_id: string; status: string; date?: string; created_at?: number; id?: string };

export function importedRate(value: unknown, fallback: number) {
  return value === undefined || value === null || String(value).trim() === '' ? fallback : Number(value);
}

export function workerAttendanceTotals(workers: WageWorker[], records: AttendanceEntry[]) {
  const byId = new Map(workers.map((worker) => [worker.id, worker]));
  const totals: Record<string, { daysWorked: number; hoursWorked: number; earned: number }> = {};
  for (const record of records) {
    const worker = byId.get(record.worker_id);
    if (!worker) continue;
    const value = attendanceValue(worker, record);
    const total = totals[worker.id] ||= { daysWorked: 0, hoursWorked: 0, earned: 0 };
    total.daysWorked += value.days;
    total.hoursWorked = money(total.hoursWorked + value.hours);
    total.earned = money(total.earned + value.base + value.overtime);
  }
  return totals;
}

export { workerPendingUnits } from '../../../backend/src/services/wages';
