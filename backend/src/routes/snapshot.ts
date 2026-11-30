import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { canUseFarm, canReadFarm, staffWorker, hasEstateFinancialAccess, assignedFarmIds } from '../services/farmAccess';
import { readAttendance } from '../services/attendanceReads';

export const snapshotRouter = Router();
snapshotRouter.use(requireAuth);

// Read related collections in parallel after one fresh Firestore session check.
// Every request reads Firestore; no estate records are cached by the Worker.
snapshotRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    switch (req.query.view) {
      case 'dashboard': {
        const [farms, workers, attendanceRecords] = await Promise.all([
          db.farm.findMany({ orderBy: { created_at: 'asc' } }),
          db.worker.findMany({ orderBy: { created_at: 'asc' } }),
          readAttendance(assignedFarmIds(req.user!)),
        ]);
        res.json({ farms: farms.filter((farm) => canReadFarm(req.user!, farm.id)), workers: workers.map((worker) => staffWorker(worker, req.user!)), attendanceRecords: attendanceRecords.filter((record) => canReadFarm(req.user!, record.farm_id)), financialAccess: hasEstateFinancialAccess(req.user!) });
        return;
      }
      case 'payments': {
        if (!hasEstateFinancialAccess(req.user!)) { res.status(403).json({ error: 'Payments require estate-wide access' }); return; }
        const [workers, payments, attendanceRecords] = await Promise.all([
          db.worker.findMany({ orderBy: { created_at: 'asc' } }),
          db.payment.findMany({ orderBy: { created_at: 'desc' } }),
          db.attendanceRecord.findMany(),
        ]);
        const workerById = new Map(workers.map((worker) => [worker.id, worker]));
        res.json({
          workers,
          payments: payments.map((payment) => {
            const worker = workerById.get(payment.worker_id);
            return { ...payment, worker: worker ? { id: worker.id, name: worker.name, role: worker.role } : null };
          }),
          attendanceRecords,
        });
        return;
      }
      case 'attendance': {
        const [farms, workers] = await Promise.all([
          db.farm.findMany({ orderBy: { created_at: 'asc' } }),
          db.worker.findMany({ orderBy: { created_at: 'asc' } }),
        ]);
        res.json({ farms: farms.filter((farm) => !farm.archived_at && canUseFarm(req.user!, farm.id)), workers: workers.filter((worker) => !worker.archived_at).map((worker) => staffWorker(worker, req.user!)) });
        return;
      }
      default:
        res.status(400).json({ error: 'Invalid snapshot view' });
    }
  } catch (err) {
    console.error('Snapshot read failed', err);
    res.status(503).json({ error: 'Estate data is temporarily unavailable. Please try again.' });
  }
});
