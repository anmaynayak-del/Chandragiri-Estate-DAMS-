import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { auditedMutation } from '../services/auditService';
import { currentRate, wageHistory, rateDescription, WorkerInputError } from '../services/wages';
import { formatDateDDMMYYYY, normalizeDate } from '../services/dates';
import { requireAdmin } from '../middleware/admin';
import { requireCreationPermission } from '../middleware/permissions';
import { requireEstateFinancialAccess, staffWorker } from '../services/farmAccess';

export const workersRouter = Router();

const validMoney = (value: unknown) => value === undefined || ((typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1_000_000_000);
const validGender = (value: unknown) => value === undefined || value === null || ['male', 'female', 'other', 'prefer_not_to_say'].includes(value as string);
class WorkerConflictError extends Error {}

workersRouter.use(requireAuth);

workersRouter.get('/changes', requireEstateFinancialAccess, async (_req, res) => {
  try { res.json({ changes: await db.workerChange.findMany({ orderBy: { created_at: 'asc' } }) }); }
  catch { res.status(500).json({ error: 'Worker changes could not be loaded' }); }
});

// GET /api/workers
workersRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const workers = await db.worker.findMany({
      orderBy: { created_at: 'asc' },
    });
    res.json({ workers: workers.filter((worker) => !worker.archived_at || (req.user!.role === 'admin' && req.query.include_archived === 'true')).map((worker) => staffWorker(worker, req.user!)) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch workers' });
  }
});

// POST /api/workers
workersRouter.post('/', requireCreationPermission('add_workers'), async (req: Request, res: Response): Promise<void> => {
  try {
    const { gender } = req.body;
    if (!validGender(gender)) { res.status(400).json({ error: 'Choose a valid gender option' }); return; }
    const { name, role, daily_wage, overtime_charge, phone, loan_amount, paid_amount, is_active } = req.body;
    const { employment_type = 'daily', hourly_rate = 0 } = req.body;
    if (!['daily', 'hourly'].includes(employment_type) || !validMoney(hourly_rate) || (employment_type === 'hourly' && (typeof role !== 'string' || !role.trim()))) {
      res.status(400).json({ error: 'Choose daily or hourly work, a work type and a valid hourly rate' }); return;
    }
    if (typeof name !== 'string' || !name.trim() || (role !== undefined && typeof role !== 'string')) {
      res.status(400).json({ error: 'A worker name and a valid role are required' });
      return;
    }
    if (![daily_wage, overtime_charge, loan_amount, paid_amount].every(validMoney)) {
      res.status(400).json({ error: 'Worker wages and balances must be nonnegative numbers' });
      return;
    }

    const now = Date.now();
    const worker = await auditedMutation(async (tx) => tx.worker.create({
      data: {
        name: name.trim(),
        gender: gender ?? null,
        role: role && role.trim() ? role.trim() : 'Field Worker',
        daily_wage: daily_wage !== undefined ? Number(daily_wage) : 500,
        overtime_charge: overtime_charge !== undefined ? Number(overtime_charge) : 80,
        employment_type, hourly_rate: Number(hourly_rate),
        phone: phone ? String(phone).trim() : null,
        loan_amount: loan_amount !== undefined ? Number(loan_amount) : 0,
        paid_amount: paid_amount !== undefined ? Number(paid_amount) : 0,
        is_active: is_active !== undefined ? Boolean(is_active) : true,
        created_by: req.user?.username || null,
        created_at: now,
        updated_at: now,
      },
    }), (worker) => ({
      action_type: 'WORKER_CREATE',
      action_description: `Worker '${worker.name}' (${worker.role}) added`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: worker.id, name: worker.name },
      req,
    }));

    res.status(201).json({ success: true, worker: staffWorker(worker, req.user!) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to create worker' });
  }
});

// PUT /api/workers/:id
workersRouter.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    if (req.body.archived !== undefined && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Only an administrator can restore archived workers.' }); return;
    }
    const allowed = new Set(['name', 'gender', 'role', 'daily_wage', 'overtime_charge', 'phone', 'loan_amount', 'paid_amount', 'is_active', 'employment_type', 'hourly_rate', 'effective_from', 'expected_updated_at', 'archived']);
    if (Object.keys(req.body).some((key) => !allowed.has(key)) ||
        (req.body.phone !== undefined && req.body.phone !== null && typeof req.body.phone !== 'string') ||
        (req.body.is_active !== undefined && typeof req.body.is_active !== 'boolean') ||
        (req.body.archived !== undefined && req.body.archived !== false)) {
      res.status(400).json({ error: 'Invalid worker details' }); return;
    }
    if (req.user!.role !== 'admin' && req.body.expected_updated_at === undefined) {
      res.status(428).json({ error: 'Reload worker details before saving.' }); return;
    }
    if (req.body.expected_updated_at !== undefined && (!Number.isSafeInteger(req.body.expected_updated_at) || req.body.expected_updated_at < 0)) {
      res.status(400).json({ error: 'Invalid worker version. Reload worker details before saving.' }); return;
    }
    const { gender } = req.body;
    if (!validGender(gender)) { res.status(400).json({ error: 'Choose a valid gender option' }); return; }
    const { id } = req.params;
    const existing = await db.worker.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }

    const { name, role, daily_wage, overtime_charge, phone, loan_amount, paid_amount, is_active } = req.body;
    if ((name !== undefined && (typeof name !== 'string' || !name.trim())) ||
        (role !== undefined && (typeof role !== 'string' || !role.trim())) ||
        ![daily_wage, overtime_charge, loan_amount, paid_amount].every(validMoney)) {
      res.status(400).json({ error: 'Valid worker name, role, wages and balances are required' });
      return;
    }

    const { employment_type, hourly_rate, effective_from, expected_updated_at } = req.body;
    if ((employment_type !== undefined && !['daily', 'hourly'].includes(employment_type)) || !validMoney(hourly_rate)) {
      res.status(400).json({ error: 'Choose a valid employment type and hourly rate' }); return;
    }
    const updated = await auditedMutation(async (tx) => {
      const current = await tx.worker.findUniqueOrThrow({ where: { id } });
      const restoring = req.body.archived === false && Boolean(current.archived_at);
      if (current.archived_at && !restoring) throw new WorkerInputError('Restore this worker before editing their details.');
      if (expected_updated_at !== undefined && expected_updated_at !== (current.updated_at ?? 0)) throw new WorkerConflictError('Worker changed while this form was open. Reload worker details and try again.');
      const now = Math.max(Date.now(), Number(current.updated_at || 0) + 1);
      const before = currentRate(current);
      const after = { ...before,
        ...(employment_type !== undefined && { employment_type }),
        ...(hourly_rate !== undefined && { hourly_rate: Number(hourly_rate) }),
        ...(role !== undefined && { role: role.trim() }),
        ...(daily_wage !== undefined && { daily_wage: Number(daily_wage) }),
        ...(overtime_charge !== undefined && { overtime_charge: Number(overtime_charge) }),
      };
      const changed = JSON.stringify(before) !== JSON.stringify(after);
      let history = current.wage_history ?? null;
      if (changed) {
        const effectiveDate = normalizeDate(effective_from);
        if (!effectiveDate) throw new WorkerInputError('Choose the date from which the new wage or work type applies');
        const entries = wageHistory(current);
        if (entries.length && effectiveDate < entries[entries.length - 1].effective_from) throw new WorkerInputError('The effective date must follow the latest wage change');
        if (entries.length >= 500) throw new WorkerInputError('Worker wage history is full. Contact the administrator.');
        if (before.employment_type !== after.employment_type) {
          const recorded = await tx.attendanceRecord.findMany({ where: { worker_id: id } });
          if (recorded.some((record) => record.date >= effectiveDate && record.status !== '0' && (record.status.startsWith('H:') !== (after.employment_type === 'hourly')))) throw new WorkerInputError('This worker already has attendance using the earlier basis. Choose an effective date after that work.');
        }
        if (!entries.length) entries.push({ ...before, effective_from: '0001-01-01', recorded_at: now, changed_by: req.user!.username });
        entries.push({ ...after, effective_from: effectiveDate, recorded_at: now, changed_by: req.user!.username });
        history = JSON.stringify(entries);
        await tx.workerChange.create({ data: { worker_id: id, worker_name: current.name, kind: 'WAGE_CHANGE', effective_from: effectiveDate, created_at: now, username: req.user!.username,
          before: JSON.stringify(before), after: JSON.stringify(after), description: `${current.name}: ${rateDescription(before)} changed to ${rateDescription(after)}, effective ${formatDateDDMMYYYY(effectiveDate)}` } });
      }
      const important = [
        restoring ? 'restored from archive' : '',
        name !== undefined && name.trim() !== current.name ? `name: ${current.name} to ${name.trim()}` : '',
        gender !== undefined && gender !== current.gender ? `gender: ${current.gender || 'Not specified'} to ${gender || 'Not specified'}` : '',
        phone !== undefined && (phone?.trim() || null) !== current.phone ? 'phone number updated' : '',
        is_active !== undefined && Boolean(is_active) !== current.is_active ? `status: ${current.is_active ? 'Active' : 'Inactive'} to ${is_active ? 'Active' : 'Inactive'}` : '',
        loan_amount !== undefined && Number(loan_amount) !== current.loan_amount ? `loan: INR ${current.loan_amount} to INR ${Number(loan_amount)}` : '',
        paid_amount !== undefined && Number(paid_amount) !== current.paid_amount ? `paid balance: INR ${current.paid_amount} to INR ${Number(paid_amount)}` : '',
      ].filter(Boolean);
      if (important.length) await tx.workerChange.create({ data: { worker_id: id, worker_name: current.name, kind: 'WORKER_CHANGE', effective_from: new Date(now + 19800000).toISOString().slice(0, 10), created_at: now, username: req.user!.username, description: `${current.name}: ${important.join('; ')}` } });
      return tx.worker.update({ where: { id }, data: {
        ...after, wage_history: history,
        ...(restoring && { archived_at: null, is_active: true }),
        ...(name !== undefined && { name: name.trim() }),
        ...(gender !== undefined && { gender }),
        ...(role !== undefined && { role: role.trim() }),
        ...(daily_wage !== undefined && { daily_wage: Number(daily_wage) }),
        ...(overtime_charge !== undefined && { overtime_charge: Number(overtime_charge) }),
        ...(phone !== undefined && { phone: phone ? String(phone).trim() : null }),
        ...(loan_amount !== undefined && { loan_amount: Number(loan_amount) }),
        ...(paid_amount !== undefined && { paid_amount: Number(paid_amount) }),
        ...(is_active !== undefined && { is_active: Boolean(is_active) }),
        updated_at: now,
      } });
    }, (updated) => ({
      action_type: 'WORKER_UPDATE',
      action_description: `Worker '${updated.name}' updated`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: updated.id, name: updated.name },
      req,
    }));

    res.json({ success: true, worker: updated });
  } catch (err: any) {
    res.status(err instanceof WorkerConflictError ? 409 : err instanceof WorkerInputError ? 400 : 500).json({ error: err?.message || 'Failed to update worker' });
  }
});

// DELETE /api/workers/:id
workersRouter.delete('/:id', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const existing = await auditedMutation(async (tx) => tx.archiveWorker(id, req.user!.username), (existing) => ({
      action_type: 'WORKER_ARCHIVE',
      action_description: `Worker '${existing.name}' archived; attendance and payments retained`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { id: existing.id, name: existing.name },
      req,
    }));
    if (!existing) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }


    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to delete worker' });
  }
});
