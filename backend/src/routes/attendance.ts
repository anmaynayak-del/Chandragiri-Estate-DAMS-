import { Router, Request, Response } from 'express';
import { db, attendanceVersion, AttendanceChangedError } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { auditedMutation } from '../services/auditService';
import { formatDateDDMMYYYY, normalizeDate } from '../services/dates';
import { canUseFarm, canReadFarm, assignedFarmIds } from '../services/farmAccess';
import { validHoursStatus, hoursFromStatus, WorkerInputError } from '../services/wages';

export const attendanceRouter = Router();

attendanceRouter.use(requireAuth);

// GET /api/attendance
attendanceRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, farm_id, month } = req.query;

    const where: any = {};
    if (date) where.date = normalizeDate(date) || String(date);
    if (farm_id) where.farm_id = String(farm_id);
    if (month) where.date = { startsWith: String(month) };

    if (farm_id && !canReadFarm(req.user!, String(farm_id))) { res.status(403).json({ error: 'You do not have access to this farm' }); return; }
    const scope = assignedFarmIds(req.user!);
    const groups = scope !== undefined && !farm_id
      ? await Promise.all(scope.map((id) => db.attendanceRecord.findMany({ where: { ...where, farm_id: id } })))
      : [await db.attendanceRecord.findMany({ where, orderBy: [{ date: 'desc' }, { created_at: 'asc' }] })];
    const records = groups.flat().filter((record) => canReadFarm(req.user!, record.farm_id)).sort((a, b) => b.date.localeCompare(a.date) || a.created_at - b.created_at);

    const attendanceMatrix: Record<string, Record<string, Record<string, string>>> = {};
    for (const rec of records) {
      if (!attendanceMatrix[rec.date]) {
        attendanceMatrix[rec.date] = {};
      }
      if (!attendanceMatrix[rec.date][rec.farm_id]) {
        attendanceMatrix[rec.date][rec.farm_id] = {};
      }
      attendanceMatrix[rec.date][rec.farm_id][rec.worker_id] = rec.status;
    }

    res.json({
      attendance: attendanceMatrix,
      records,
      ...(date && farm_id ? { versions: Object.fromEntries(records.map((record) => [record.worker_id, attendanceVersion(record)])) } : {}),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch attendance' });
  }
});

// POST /api/attendance
attendanceRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, farm_id, records, expected } = req.body;
    const canonicalDate = normalizeDate(date);
    if (!canUseFarm(req.user!, farm_id)) {
      res.status(403).json({ error: 'You do not have attendance access to this farm' });
      return;
    }
    if (!canonicalDate || typeof farm_id !== 'string' || !farm_id || !records || typeof records !== 'object' || Array.isArray(records)) {
      res.status(400).json({ error: 'date, farm_id, and records map are required' });
      return;
    }
    const entries = Object.entries(records).map(([id, value]): [string, string] => [id, String(value)]);
    if (!entries.length) { res.status(400).json({ error: 'Choose at least one worker before saving attendance' }); return; }
    if (!expected || typeof expected !== 'object' || Array.isArray(expected) || entries.some(([id]) => !Object.hasOwn(expected, id) || (expected[id] !== null && typeof expected[id] !== 'string'))) {
      res.status(428).json({ error: 'Reload attendance before saving so newer changes can be protected.' }); return;
    }
    if (entries.some(([, status]) => !['1', '0.5', 'OT', '0'].includes(status) && !validHoursStatus(status))) {
      res.status(400).json({ error: 'Invalid attendance status' });
      return;
    }
    const farm = await auditedMutation(async (tx) => tx.saveAttendance(canonicalDate, farm_id, entries, req.user!.username, expected), (farm) => ({
      action_type: 'ATTENDANCE_RECORD',
      action_description: `Recorded attendance for ${entries.length} ${entries.length === 1 ? 'worker' : 'workers'} at '${farm.name}' on ${formatDateDDMMYYYY(canonicalDate)}`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { date: canonicalDate, farm_id, farm_name: farm.name, count: entries.length },
      req,
    }));
    if (!farm) {
      res.status(404).json({ error: 'Selected farm not found' });
      return;
    }

    res.json({ success: true, count: entries.length, versions: farm.versions });
  } catch (err: any) {
    res.status(err instanceof AttendanceChangedError ? 409 : err instanceof WorkerInputError ? 400 : err?.message === 'One or more workers were not found' ? 404 : 500).json({ error: err?.message || 'Failed to save attendance' });
  }
});

// DELETE /api/attendance
attendanceRouter.delete('/', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, farm_id } = req.query;
    const canonicalDate = normalizeDate(date);
    if (!canonicalDate) {
      res.status(400).json({ error: 'A valid date query parameter is required' });
      return;
    }

    const where: any = { date: canonicalDate };
    if (farm_id) {
      where.farm_id = String(farm_id);
    }

    const count = await auditedMutation(async (tx) => {
      const records = await tx.attendanceRecord.findMany({ where });
      const hourly = records.filter((record) => record.status.startsWith('H:') && hoursFromStatus(record.status) > 0);
      const workers = await tx.worker.findByIds(hourly.map((record) => record.worker_id));
      for (const record of hourly) await tx.workerChange.create({ data: { worker_id: record.worker_id, worker_name: workers.get(record.worker_id)?.name || record.worker_id, kind: 'HOURS_DELETE', effective_from: record.date, created_at: Date.now(), username: req.user!.username, farm_id: record.farm_id, before: String(hoursFromStatus(record.status)), after: 'Deleted', description: `${workers.get(record.worker_id)?.name || record.worker_id}: ${hoursFromStatus(record.status)} hours on ${formatDateDDMMYYYY(record.date)} deleted with attendance` } });
      return tx.attendanceRecord.remove(records);
    }, (count) => ({
      action_type: 'ATTENDANCE_DELETE',
      action_description: `Deleted ${count.count} attendance records for date ${formatDateDDMMYYYY(canonicalDate)}${farm_id ? ` at farm ${farm_id}` : ''}`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { date: canonicalDate, farm_id, deleted_count: count.count },
      req,
    }));

    res.json({ success: true, count: count.count });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to delete attendance' });
  }
});
