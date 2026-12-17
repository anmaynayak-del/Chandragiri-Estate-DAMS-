import { db } from '../db/estate';
import { formatDateDDMMYYYY, indiaDateDDMMYYYY, indiaDateTimeDDMMYYYY, isDate } from './dates';
import { attendanceValue, rateAt, attendanceStatusLabel } from './wages';
import { readAttendance } from './attendanceReads';

export type ReportCell = string | number | null | { value: number; formula: string };
export type ReportSheet = { name: string; rows: ReportCell[][]; merges?: number[][]; widths?: number[]; headerRows?: number[]; sundayColumns?: number[]; notices?: string[] };
export type EstateReport = { start: string; end: string; sheets: ReportSheet[] };
export type ReportFilter = { start?: string; end?: string; farms?: string[]; audit?: boolean; excludePayments?: boolean };
export const columnName = (index: number): string => index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26);

export async function estateReport(filter: ReportFilter = {}): Promise<EstateReport> {
  const [allFarms, allWorkers, attendance, payments, logs, changes] = await Promise.all([
    db.farm.findMany({ orderBy: { created_at: 'asc' } }), db.worker.findMany({ orderBy: { created_at: 'asc' } }),
    readAttendance(filter.farms?.length ? filter.farms : undefined), filter.excludePayments ? Promise.resolve([]) : db.payment.findMany(), filter.audit ? db.auditLog.findMany({ orderBy: { created_at: 'asc' } }) : Promise.resolve([]),
    db.workerChange.findMany({ orderBy: { created_at: 'asc' } }),
  ]);
  const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = indiaDate.format(new Date());
  // Unbounded exports must also include payments and optional audit history
  // that fall outside the attendance dates.
  const dates = [
    ...attendance.filter((record) => !filter.farms?.length || filter.farms.includes(record.farm_id)).map((record) => record.date),
    ...payments.map((payment) => payment.date),
    ...logs.map((log) => indiaDate.format(new Date(log.created_at))),
    ...changes.filter((change) => change.kind === 'AI_ATTENDANCE_CHANGE' && (!filter.farms?.length || filter.farms.includes(String(change.farm_id)))).map((change) => String(change.effective_from)),
  ].sort();
  const start = filter.start || dates[0] || today.slice(0, 7) + '-01';
  const end = filter.end || [today, dates.at(-1) || today].sort().at(-1)!;
  if (!isDate(start) || !isDate(end) || start > end) throw new Error('Choose a valid start and end date');
  if ((Date.parse(end) - Date.parse(start)) / 86400000 > 3660) throw new Error('Export a range of ten years or less');
  const farms = filter.farms?.length ? allFarms.filter((farm) => filter.farms!.includes(farm.id)) : allFarms;
  if (filter.farms?.some((id) => !allFarms.some((farm) => farm.id === id))) throw new Error('A selected farm no longer exists');
  const farmIds = new Set(farms.map((farm) => farm.id));
  const records = attendance.filter((record) => record.date >= start && record.date <= end && farmIds.has(record.farm_id));
  const selectedWorkerIds = new Set(records.map((record) => record.worker_id));
  const workers = filter.excludePayments ? allWorkers.filter((worker) => selectedWorkerIds.has(worker.id)) : allWorkers;
  const sheets: ReportSheet[] = [];
  const years = Array.from({ length: Number(end.slice(0, 4)) - Number(start.slice(0, 4)) + 1 }, (_, i) => Number(start.slice(0, 4)) + i);
  const index = new Map(records.map((record) => [`${record.date}:${record.farm_id}:${record.worker_id}`, record.status]));
  for (const year of years) {
    const att: ReportSheet = { name: `ATT-${String(year).slice(-2)}`, rows: [], merges: [], widths: [22, ...Array(37).fill(5), 9, 9], headerRows: [], sundayColumns: [1, 8, 15, 22, 29, 36] };
    const wages: ReportSheet = { name: `MW-${String(year).slice(-2)}`, rows: [['Month', 'Name', 'Wages', ...farms.map((farm) => `${farm.name} Days`), ...farms.map((farm) => `${farm.name} Wages`), 'Total Days', 'Overtime Pay', 'Total Earned', ...farms.map((farm) => `${farm.name} Hours`), 'Total Hours']], widths: [15, 20, 12, ...Array(farms.length * 3 + 4).fill(16)], headerRows: [0], merges: [] };
    for (let month = 1; month <= 12; month++) {
      const ym = `${year}-${String(month).padStart(2, '0')}`;
      if (ym < start.slice(0, 7) || ym > end.slice(0, 7)) continue;
      const firstDay = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const caption = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
      const title = att.rows.length;
      att.rows.push([caption]); att.merges!.push([title, 0, title, 39]); att.headerRows!.push(title);
      att.rows.push(['', ...Array.from({ length: 37 }, (_, d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d % 7]), 'Days', 'Hours']);
      att.headerRows!.push(title + 1);
      const totalCells = new Map<string, { ref: string; hoursRef: string; hours: number; days: number; base: number; overtime: number; baseFormula: string; otFormula: string }>();
      for (const farm of farms) {
        const header = att.rows.length;
        att.rows.push([farm.name, ...Array.from({ length: 37 }, (_, i) => i >= firstDay && i < firstDay + daysInMonth ? i - firstDay + 1 : null), 'Days', 'Hours']);
        att.headerRows!.push(header);
        for (const worker of workers) {
          const row = att.rows.length + 1;
          const cells = Array.from({ length: 37 }, (_, i) => {
            const day = i - firstDay + 1;
            const date = `${ym}-${String(day).padStart(2, '0')}`;
            if (day < 1 || day > daysInMonth || date < start || date > end) return null;
            const status = index.get(`${date}:${farm.id}:${worker.id}`);
            return status === undefined ? null : status === 'OT' ? 'OT' : status.startsWith('H:') ? Number(status.slice(2)) : Number(status);
          });
          const work = records.filter((record) => record.worker_id === worker.id && record.farm_id === farm.id && record.date.startsWith(ym));
          const values = work.map((record) => ({ record, value: attendanceValue(worker, record) }));
          const cellRef = (date: string) => `'${att.name}'!${columnName(firstDay + Number(date.slice(8)))}${row}`;
          const baseFormula = values.map(({ record, value }) => record.status === 'OT' ? `ROUND(IF(${cellRef(record.date)}="OT",${value.rate.daily_wage},0),2)` : `ROUND(${cellRef(record.date)}*${record.status.startsWith('H:') ? value.rate.hourly_rate : value.rate.daily_wage},2)`).join('+') || '0';
          const otRates = new Set(values.filter(({ record }) => record.status === 'OT').map(({ value }) => value.rate.overtime_charge));
          const otFormula = otRates.size <= 1 ? `COUNTIF('${att.name}'!B${row}:AL${row},"OT")*${[...otRates][0] ?? rateAt(worker, `${ym}-01`).overtime_charge}` : values.filter(({ record }) => record.status === 'OT').map(({ record, value }) => `IF(${cellRef(record.date)}="OT",${value.rate.overtime_charge},0)`).join('+');
          const daily = values.filter(({ record }) => !record.status.startsWith('H:'));
          const hourly = values.filter(({ record }) => record.status.startsWith('H:'));
          const dayCount = values.reduce((sum, { value }) => sum + value.days, 0);
          const hours = values.reduce((sum, { value }) => sum + value.hours, 0);
          const localRef = (date: string) => `${columnName(firstDay + Number(date.slice(8)))}${row}`;
          const daysFormula = hourly.length ? `SUM(${daily.filter(({ record }) => record.status !== 'OT').map(({ record }) => localRef(record.date)).join(',') || '0'})+COUNTIF(B${row}:AL${row},"OT")` : `SUM(B${row}:AL${row})+COUNTIF(B${row}:AL${row},"OT")`;
          const hoursFormula = `SUM(${hourly.map(({ record }) => localRef(record.date)).join(',') || '0'})`;
          const label = hourly.length ? `${worker.name} (${daily.some(({ value }) => value.days > 0) ? 'days / hours' : 'hours'})` : worker.name;
          att.rows.push([label, ...cells, { value: dayCount, formula: daysFormula }, { value: hours, formula: hoursFormula }]);
          totalCells.set(`${farm.id}:${worker.id}`, { ref: `'${att.name}'!AM${row}`, hoursRef: `'${att.name}'!AN${row}`, hours, days: dayCount, base: values.reduce((sum, { value }) => sum + value.base, 0), overtime: values.reduce((sum, { value }) => sum + value.overtime, 0), baseFormula, otFormula });
        }
        att.rows.push([]);
      }
      const wageStart = wages.rows.length;
      for (const worker of workers) {
        const totals = farms.map((farm) => totalCells.get(`${farm.id}:${worker.id}`)!);
        const row = wages.rows.length + 1;
        const firstWage = 3 + farms.length;
        const daysCol = firstWage + farms.length;
        const otCol = daysCol + 1;
        const totalDays = totals.reduce((sum, item) => sum + item.days, 0);
        const ot = totals.reduce((sum, item) => sum + item.overtime, 0);
        const monthRates = new Set(records.filter((record) => record.worker_id === worker.id && record.date.startsWith(ym)).map((record) => { const rate = rateAt(worker, record.date); return `${rate.employment_type}:${rate.employment_type === 'hourly' ? rate.hourly_rate : rate.daily_wage}`; }));
        const firstWork = records.find((record) => record.worker_id === worker.id && record.date.startsWith(ym));
        const monthRate = rateAt(worker, firstWork?.date || `${ym}-${String(daysInMonth).padStart(2, '0')}`);
        wages.rows.push([caption, worker.name, monthRates.size > 1 ? 'Varies; see Work Details' : monthRate.employment_type === 'hourly' ? `${monthRate.hourly_rate}/hour` : monthRate.daily_wage,
          ...totals.map((item) => ({ value: item.days, formula: item.ref })),
          ...totals.map((item) => ({ value: item.base, formula: item.baseFormula })),
          { value: totalDays, formula: farms.length ? `SUM(D${row}:${columnName(firstWage - 1)}${row})` : '0' }, { value: ot, formula: totals.map((item) => item.otFormula).join('+') || '0' },
          { value: totals.reduce((sum, item) => sum + item.base, 0) + ot, formula: farms.length ? `SUM(${columnName(firstWage)}${row}:${columnName(daysCol - 1)}${row})+${columnName(otCol)}${row}` : `${columnName(otCol)}${row}` },
          ...totals.map((item) => ({ value: item.hours, formula: item.hoursRef })),
          { value: totals.reduce((sum, item) => sum + item.hours, 0), formula: farms.length ? `SUM(${columnName(otCol + 2)}${row}:${columnName(otCol + 1 + farms.length)}${row})` : '0' },
        ]);
      }
      const numericValue = (value: ReportCell | undefined) => typeof value === 'number' ? value : value && typeof value === 'object' ? value.value : 0;
      const footer: ReportCell[] = [caption, 'Total', null];
      for (let c = 3; c < wages.rows[0].length; c++) {
        footer.push({ value: wages.rows.slice(wageStart).reduce((sum, row) => sum + numericValue(row[c]), 0), formula: workers.length ? `SUM(${columnName(c)}${wageStart + 1}:${columnName(c)}${wages.rows.length})` : '0' });
      }
      wages.headerRows!.push(wages.rows.length);
      wages.rows.push(footer, []);
    }
    sheets.push(att, wages);
  }
  const selectedWorkers = new Set(records.map((record) => record.worker_id));
  const relevantChanges = changes.filter((change) => (!filter.excludePayments || change.farm_id || change.kind === 'WAGE_CHANGE') && String(change.effective_from) <= end &&
    (change.kind !== 'AI_ATTENDANCE_CHANGE' || String(change.effective_from) >= start) &&
    (!filter.farms?.length || (change.farm_id ? farmIds.has(String(change.farm_id)) : selectedWorkers.has(String(change.worker_id)))) &&
    (!change.farm_id || farmIds.has(String(change.farm_id))));
  const notices = relevantChanges.map((change) => `${indiaDateDDMMYYYY(Number(change.created_at))} | ${change.description} | By ${change.username}`);
  for (const sheet of sheets.filter((sheet) => sheet.name.startsWith('MW-'))) sheet.notices = notices;
  const reportPayments = payments.filter((payment) => payment.date >= start && payment.date <= end && (!filter.farms?.length || selectedWorkers.has(payment.worker_id)));
  if (!filter.excludePayments) sheets.push({ name: 'Payments', rows: [['Date', 'Worker', 'Type', 'Amount', 'Notes'], ...reportPayments.map((payment) => [formatDateDDMMYYYY(payment.date), workers.find((worker) => worker.id === payment.worker_id)?.name || payment.worker_id, payment.type, payment.amount, payment.notes || ''])], widths: [15, 22, 18, 15, 50], headerRows: [0], notices });
  if (records.some((record) => record.status.startsWith('H:')) || relevantChanges.length) {
    sheets.push({ name: 'Work Details', rows: [['Date', 'Farm', 'Worker', 'Work Type', 'Basis', 'Days', 'Hours', 'Rate (INR)', 'Overtime (INR)', 'Earned (INR)'], ...records.map((record) => {
      const worker = workers.find((item) => item.id === record.worker_id);
      const value = attendanceValue(worker || {}, record);
      return [formatDateDDMMYYYY(record.date), farms.find((farm) => farm.id === record.farm_id)?.name || record.farm_id, worker?.name || record.worker_id, value.rate.role, record.status.startsWith('H:') ? 'Hourly' : 'Daily', value.days, value.hours, record.status.startsWith('H:') ? value.rate.hourly_rate : value.rate.daily_wage, value.overtime, value.base + value.overtime];
    })], headerRows: [0], widths: [15, 20, 22, 20, 12, 10, 10, 16, 18, 18] });
  }
  if (filter.audit) {
    const lower = Date.parse(`${start}T00:00:00+05:30`), upper = Date.parse(`${end}T00:00:00+05:30`) + 86400000;
    const selected = logs.filter((log) => {
      let farmId: string | undefined;
      try { farmId = log.details ? JSON.parse(log.details).farm_id : undefined; } catch {}
      return log.created_at >= lower && log.created_at < upper && (!filter.farms?.length || !farmId || farmIds.has(farmId));
    });
    sheets.push({ name: 'Audit Logs', rows: [['ID', 'Timestamp', 'User', 'Action', 'Description', 'Details'], ...selected.map((log) => [log.id, indiaDateTimeDDMMYYYY(log.created_at), log.username, log.action_type, log.action_description, log.details || ''])], widths: [36, 25, 20, 25, 60, 80], headerRows: [0] });
  }
  const aiChanges = relevantChanges.filter((change) => change.kind === 'AI_ATTENDANCE_CHANGE');
  if (aiChanges.length) sheets.push({ name: 'Attendance Changes', rows: [['Work Date', 'Farm', 'Worker', 'Previous Attendance', 'Updated Attendance', 'Source', 'Changed By', 'Recorded At', 'Description'],
    ...aiChanges.map((change) => [formatDateDDMMYYYY(String(change.effective_from)), farms.find((farm) => farm.id === change.farm_id)?.name || String(change.farm_id), String(change.worker_name), attendanceStatusLabel(String(change.before)), attendanceStatusLabel(String(change.after)), 'AI', String(change.username), indiaDateTimeDDMMYYYY(Number(change.created_at)), String(change.description)]),
  ], widths: [16, 22, 24, 22, 22, 12, 22, 26, 85], headerRows: [0] });
  return { start, end, sheets };
}
