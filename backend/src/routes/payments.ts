import { Router, Request, Response } from 'express';
import { db } from '../db/estate';
import { requireAuth } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { auditedMutation } from '../services/auditService';
import { formatDateDDMMYYYY, normalizeDate } from '../services/dates';
import { hasEstateFinancialAccess, requireEstateFinancialAccess } from '../services/farmAccess';
import { createHash } from 'node:crypto';
import { indiaToday, money } from '../services/wages';

class PaymentConflictError extends Error {}

export const paymentsRouter = Router();

paymentsRouter.use(requireAuth);

// GET /api/payments
paymentsRouter.get('/', requireEstateFinancialAccess, async (req: Request, res: Response): Promise<void> => {
  try {
    const { worker_id, start_date, end_date } = req.query;

    const where: any = {};
    if (worker_id) where.worker_id = String(worker_id);

    if (start_date || end_date) {
      where.date = {};
      if (start_date) where.date.gte = normalizeDate(start_date) || String(start_date);
      if (end_date) where.date.lte = normalizeDate(end_date) || String(end_date);
    }

    const payments = await db.payment.findMany({ where, orderBy: { created_at: 'desc' } });
    const workers = await db.worker.findByIds(payments.map((payment) => payment.worker_id));
    res.json({ payments: payments.map((payment) => {
      const worker = workers.get(payment.worker_id);
      return { ...payment, worker: worker ? { id: worker.id, name: worker.name, role: worker.role } : null };
    }) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch payments' });
  }
});

// POST /api/payments
paymentsRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const { worker_id, amount, type, date, notes, request_id } = req.body;

    if (typeof worker_id !== 'string' || !worker_id ||
        !['number', 'string'].includes(typeof amount) || (typeof amount === 'string' && !amount.trim()) ||
        !Number.isFinite(Number(amount)) || Number(amount) <= 0 || Number(amount) > 1_000_000_000 || money(Number(amount)) !== Number(amount)) {
      res.status(400).json({ error: 'Choose a worker and a positive amount with at most two decimal places (up to INR 1,000,000,000)' });
      return;
    }
    if (request_id !== undefined && (typeof request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request_id))) {
      res.status(400).json({ error: 'Invalid payment request ID. Reload and try again.' }); return;
    }
    if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 2000)) {
      res.status(400).json({ error: 'Payment notes must be text of at most 2,000 characters' }); return;
    }

    const paymentType = type || 'wage';
    if (!['wage', 'advance_loan', 'settlement'].includes(paymentType)) {
      res.status(400).json({ error: 'Invalid payment type' });
      return;
    }
    const payAmount = Number(amount);
    const payDate = date !== undefined ? normalizeDate(date) : indiaToday();
    if (!payDate) {
      res.status(400).json({ error: 'A valid payment date is required' });
      return;
    }

    const now = Date.now();
    const paymentNotes = typeof notes === 'string' ? notes.trim() || null : null;
    const requestKey = request_id === undefined ? undefined : createHash('sha256').update(JSON.stringify([req.user!.id, request_id])).digest('hex');
    const fingerprint = createHash('sha256').update(JSON.stringify([worker_id, payAmount, paymentType, payDate, paymentNotes])).digest('hex');

    // Transactionally create payment and update worker balances
    const result = await auditedMutation(async (tx) => {
      if (requestKey) {
        const receipt = await tx.paymentRequest.findUnique({ where: { id: requestKey } });
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) throw new PaymentConflictError('This payment attempt has different details. Reload balances before recording another payment.');
          const payment = await tx.payment.findUnique({ where: { id: String(receipt.payment_id) } });
          if (!payment) throw new PaymentConflictError('This payment was already processed and later removed. Reload balances before recording another payment.');
          return { payment, worker: null, replayed: true };
        }
      }
      const currentWorker = await tx.worker.findUnique({ where: { id: worker_id } });
      // Restricted staff record payments for the same workers shown in Workforce.
      if (!currentWorker || (currentWorker.archived_at && !hasEstateFinancialAccess(req.user!))) return null;
      let updatedLoan = money(currentWorker.loan_amount);
      let updatedPaid = money(currentWorker.paid_amount);

      if (paymentType === 'advance_loan') {
        updatedLoan = money(updatedLoan + payAmount);
      } else if (paymentType === 'settlement') {
        if (payAmount > updatedLoan) {
          throw new Error('Settlement cannot exceed the outstanding loan');
        }
        updatedLoan = money(updatedLoan - payAmount);
      } else if (paymentType === 'wage') {
        updatedPaid = money(updatedPaid + payAmount);
      }

      await tx.worker.patch([currentWorker], {
        loan_amount: updatedLoan,
        paid_amount: updatedPaid,
        updated_at: Math.max(now, (currentWorker.updated_at ?? 0) + 1),
      });

      const payment = await tx.payment.create({
        data: {
          worker_id,
          amount: payAmount,
          type: paymentType,
          date: payDate,
          notes: paymentNotes,
          recorded_by: req.user?.username || null,
          created_at: now,
        },
      });
      if (requestKey) await tx.paymentRequest.create({ data: { id: requestKey, fingerprint, payment_id: payment.id, created_at: now } });
      return { payment, worker: currentWorker, replayed: false };
    }, (result) => result.replayed ? null : ({
      action_type: 'PAYMENT_RECORD',
      action_description: `Recorded ${paymentType} payment of ₹${payAmount} for ${result.worker!.name}`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { payment_id: result.payment.id, worker_id, worker_name: result.worker!.name, amount: payAmount, type: paymentType },
      req,
    }));
    if (!result) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    const { payment } = result;
    if (result.replayed) { res.json({ success: true, payment, replayed: true }); return; }

    res.status(201).json({ success: true, payment });
  } catch (err: any) {
    res.status(err instanceof PaymentConflictError ? 409 : err?.message === 'Settlement cannot exceed the outstanding loan' ? 400 : 500).json({ error: err?.message || 'Failed to record payment' });
  }
});

// DELETE /api/payments/all (Admin Only)
paymentsRouter.delete('/all', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const count = await auditedMutation(async (tx) => {
      const workers = await tx.worker.findMany();
      const deleted = await tx.payment.deleteMany();
      await tx.worker.patch(workers, { paid_amount: 0, loan_amount: 0, updated_at: Date.now() });
      return deleted;
    }, (count) => ({
      action_type: 'PAYMENTS_CLEAR_ALL',
      action_description: `Admin cleared all payment records (${count.count} deleted) and reset worker wage/loan balances`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { deleted_count: count.count },
      req,
    }));

    res.json({ success: true, count: count.count });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to clear payments' });
  }
});

// DELETE /api/payments?start_date=...&end_date=... (Admin Only)
paymentsRouter.delete('/', requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { start_date, end_date } = req.query;

    if (!start_date || !end_date) {
      res.status(400).json({ error: 'start_date and end_date are required' });
      return;
    }
    const start = normalizeDate(start_date);
    const end = normalizeDate(end_date);
    if (!start || !end || start > end) {
      res.status(400).json({ error: 'A valid date range is required' });
      return;
    }

    const count = await auditedMutation(async (tx) => {
      const where = { date: { gte: start, lte: end } };
      const deletedPayments = await tx.payment.findMany({ where });
      const affectedWorkers = new Set(deletedPayments.map((payment) => payment.worker_id));
      const result = await tx.payment.remove(deletedPayments);

      for (const workerId of affectedWorkers) {
        const worker = await tx.worker.findUnique({ where: { id: workerId } });
        if (!worker) continue;
        const removed = deletedPayments.filter((payment) => payment.worker_id === workerId);
        const removedWages = removed.filter((payment) => payment.type === 'wage').reduce((sum, payment) => sum + payment.amount, 0);
        const removedAdvances = removed.filter((payment) => payment.type === 'advance_loan').reduce((sum, payment) => sum + payment.amount, 0);
        const removedSettlements = removed.filter((payment) => payment.type === 'settlement').reduce((sum, payment) => sum + payment.amount, 0);
        const newLoan = money(worker.loan_amount - removedAdvances + removedSettlements);
        if (newLoan < -0.000001) {
          throw new Error('Cannot remove an advance while its loan settlements remain. Include those settlements in the date range.');
        }
        await tx.worker.patch([worker], {
          paid_amount: money(Math.max(0, worker.paid_amount - removedWages)), loan_amount: Math.max(0, newLoan), updated_at: Date.now(),
        });
      }
      return result;
    }, (count) => ({
      action_type: 'PAYMENTS_DELETE_RANGE',
      action_description: `Admin deleted payments between ${formatDateDDMMYYYY(start)} and ${formatDateDDMMYYYY(end)} (${count.count} records)`,
      username: req.user!.username,
      user_id: req.user!.id,
      details: { start_date: start, end_date: end, deleted_count: count.count },
      req,
    }));

    res.json({ success: true, count: count.count });
  } catch (err: any) {
    res.status(err?.message?.startsWith('Cannot remove an advance') ? 409 : 500).json({ error: err?.message || 'Failed to delete payment range' });
  }
});
