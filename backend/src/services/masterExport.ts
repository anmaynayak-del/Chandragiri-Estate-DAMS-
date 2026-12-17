import { db } from '../db/estate';
import { formatDateDDMMYYYY, indiaDateTimeDDMMYYYY } from './dates';
import type { ReportSheet } from './reportService';

// Business records only. Authentication credentials, sessions and push endpoints
// are deliberately excluded from downloadable spreadsheets.
export async function masterExport(): Promise<ReportSheet[]> {
  const [workers, farms, attendance, payments, changes] = await Promise.all([
    db.worker.findMany(), db.farm.findMany(), db.attendanceRecord.findMany(), db.payment.findMany(), db.workerChange.findMany(),
  ]);
  const time = (value: unknown) => Number(value) ? indiaDateTimeDDMMYYYY(Number(value)) : '';
  return [
    { name: 'Workers', rows: [['ID', 'Name', 'Gender', 'Work Type', 'Basis', 'Daily Wage', 'Hourly Rate', 'Overtime Rate', 'Loan Balance', 'Paid Balance', 'Active', 'Archived At', 'Phone', 'Wage History', 'Created By', 'Created At', 'Updated At'], ...workers.map((worker) => [worker.id, worker.name, worker.gender || '', worker.role, worker.employment_type, worker.daily_wage, worker.hourly_rate, worker.overtime_charge, worker.loan_amount, worker.paid_amount, worker.is_active ? 'Yes' : 'No', time(worker.archived_at), worker.phone || '', worker.wage_history || '', worker.created_by || '', time(worker.created_at), time(worker.updated_at)])], widths: [38, 24, 16, 24, 14, 16, 16, 16, 18, 18, 12, 26, 20, 80] },
    { name: 'Farms', rows: [['ID', 'Name', 'Location', 'Archived At', 'Created By', 'Created At', 'Updated At'], ...farms.map((farm) => [farm.id, farm.name, farm.location || '', time(farm.archived_at), farm.created_by || '', time(farm.created_at), time(farm.updated_at)])], widths: [38, 24, 40, 26, 24, 26, 26] },
    { name: 'Attendance Records', rows: [['ID', 'Work Date', 'Farm ID', 'Worker ID', 'Status', 'Notes', 'Recorded By', 'Created At', 'Updated At'], ...attendance.map((record) => [record.id, formatDateDDMMYYYY(record.date), record.farm_id, record.worker_id, record.status, record.notes || '', record.recorded_by || '', time(record.created_at), time(record.updated_at)])], widths: [38, 18, 38, 38, 18, 50, 24, 26, 26] },
    { name: 'Payment Records', rows: [['ID', 'Date', 'Worker ID', 'Type', 'Amount', 'Notes', 'Recorded By', 'Created At'], ...payments.map((payment) => [payment.id, formatDateDDMMYYYY(payment.date), payment.worker_id, payment.type, payment.amount, payment.notes || '', payment.recorded_by || '', time(payment.created_at)])], widths: [38, 18, 38, 18, 18, 50, 24, 26, 26] },
    { name: 'Worker Change History', rows: [['ID', 'Worker ID', 'Worker', 'Change', 'Effective / Work Date', 'Description', 'Changed By', 'Previous', 'New', 'Recorded At'], ...changes.map((change) => [change.id, String(change.worker_id || ''), String(change.worker_name || ''), String(change.kind || ''), change.effective_from ? formatDateDDMMYYYY(String(change.effective_from)) : '', String(change.description || ''), String(change.username || ''), String(change.before || ''), String(change.after || ''), time(change.created_at)])], widths: [38, 38, 24, 26, 20, 80, 24, 60, 60, 26] },
  ];
}
