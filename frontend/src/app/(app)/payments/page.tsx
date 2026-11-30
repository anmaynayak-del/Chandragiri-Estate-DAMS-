'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useToast } from '../../../context/ToastContext';
import { api, request } from '../../../lib/api';
import { Payment, Worker, PaymentType, AttendanceRecord } from '../../../types';
import Modal from '../../../components/Modal';
import { downloadWorkbook } from '../../../lib/excel';
import { useRefreshOnFocus } from '../../../lib/useRefreshOnFocus';
import { localDateString } from '../../../lib/dates';
import { workerAttendanceTotals } from '../../../lib/attendanceTotals';
import { rateAt } from '../../../lib/wages';
import { useAuth } from '../../../context/AuthContext';
import { canViewPayments } from '../../../lib/access';
import { pendingPaymentId, finishPaymentAttempt, PaymentDraft } from '../../../lib/paymentAttempts';

export default function PaymentsPage() {
  const { showToast } = useToast();
  const { user } = useAuth();
  const financialAccess = canViewPayments(user);

  const [workers, setWorkers] = useState<Worker[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Payment Modal
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [selectedWorker, setSelectedWorker] = useState<Worker | null>(null);
  const [amount, setAmount] = useState('');
  const [paymentType, setPaymentType] = useState<PaymentType>('wage');
  const [paymentDate, setPaymentDate] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const paymentInFlight = useRef(false);

  useEffect(() => setPaymentDate(localDateString()), []);

  const fetchData = useCallback(async () => {
    if (!financialAccess) { setLoading(false); return; }
    setLoading(true);
    try {
      const snapshot = await api.getPaymentsSnapshot();
      setWorkers(snapshot.workers);
      setPayments(snapshot.payments);
      setAttendanceRecords(snapshot.attendanceRecords);
    } catch {
      setWorkers([]);
      setPayments([]);
      setAttendanceRecords([]);
      showToast('Payments could not be loaded. Check your connection and try again.', true);
    } finally {
      setLoading(false);
    }
  }, [showToast, financialAccess]);
  useRefreshOnFocus(fetchData);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Compute earned wages and days worked per worker from actual attendance records
  const workerStats = React.useMemo(() => workerAttendanceTotals(workers, attendanceRecords), [attendanceRecords, workers]);

  const handleOpenPayModal = (worker: Worker, type: PaymentType = 'wage') => {
    setSelectedWorker(worker);
    setPaymentType(type);
    setAmount('');
    setPaymentDate(localDateString());
    setNotes('');
    setIsPayModalOpen(true);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (paymentInFlight.current) return;
    const numericAmount = Number(amount);
    if (!user || !selectedWorker || !amount || !Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1_000_000_000 || Math.round((numericAmount + Number.EPSILON) * 100) / 100 !== numericAmount) {
      showToast('Enter a positive amount with at most two decimal places', true);
      return;
    }

    const draft: PaymentDraft = { worker_id: selectedWorker.id, amount: numericAmount, type: paymentType, date: paymentDate, notes: notes.trim() || undefined };
    let requestId = '';
    paymentInFlight.current = true;
    setSubmitting(true);
    try {
      requestId = pendingPaymentId(user.id, draft);
      await api.recordPayment({ ...draft, request_id: requestId });
      finishPaymentAttempt(user.id, draft, requestId);
      showToast(`Recorded ${paymentType} payment of ₹${amount} for ${selectedWorker.name}`);
      setIsPayModalOpen(false);
      fetchData();
    } catch (err) {
      if (err instanceof Error && 'status' in err && [400, 403, 404, 409].includes(Number(err.status))) finishPaymentAttempt(user.id, draft, requestId);
      showToast((err instanceof Error && err.message) || 'Failed to record payment', true);
    } finally {
      paymentInFlight.current = false;
      setSubmitting(false);
    }
  };

  const filteredWorkers = workers.filter((w) =>
    w.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const showWorkerHours = (worker: Worker) =>
    rateAt(worker, localDateString()).employment_type === 'hourly' &&
    (workerStats[worker.id]?.earned || 0) > (Number(worker.paid_amount) || 0);
  const showHoursColumn = filteredWorkers.some(showWorkerHours);

  const handleExportPaymentsExcel = async () => {
    try {
      const { changes } = await request<{ changes: { description: string; created_at: number; username: string }[] }>('/workers/changes');
      const notices = changes.map((change) => `${new Date(change.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | ${change.description} | By ${change.username}`);
      const exportHoursColumn = workers.some(showWorkerHours);
      const balancesData = workers.map((w) => {
        const st = workerStats[w.id] || { daysWorked: 0, earned: 0 };
        const paid = Number(w.paid_amount) || 0;
        const loan = Number(w.loan_amount) || 0;
        const pendingWage = Math.max(0, st.earned - paid);
        const rate = rateAt(w, localDateString());
        return {
          Worker: w.name,
          Role: w.role,
          'Current Rate (INR)': rate.employment_type === 'hourly' ? `${rate.hourly_rate}/hour` : `${rate.daily_wage}/day`,
          'Days Worked': st.daysWorked,
          ...(exportHoursColumn ? { 'Hours Worked': showWorkerHours(w) ? st.hoursWorked || 0 : '' } : {}),
          'Total Earned (₹)': st.earned,
          'Total Paid (₹)': paid,
          'Active Loans (₹)': loan,
          'Pending Wages (₹)': pendingWage,
        };
      });
      const transactionsData = payments.map((p) => {
        const workerName = p.worker?.name || workers.find((w) => w.id === p.worker_id)?.name || 'Unknown';
        return {
          Date: p.date,
          Worker: workerName,
          Type: p.type === 'wage' ? 'Wage Settlement' : p.type === 'advance_loan' ? 'Advance Loan' : 'Full Settlement',
          'Amount (₹)': p.amount,
          Notes: p.notes || '',
          'Recorded By': p.recorded_by || 'Admin',
        };
      });
      const dateStr = localDateString();
      await downloadWorkbook(`Chandragiri_Payments_Report_${dateStr}.xlsx`, { 'Worker Balances': balancesData, Transactions: transactionsData }, notices);
      showToast('Payments report exported to Excel');
    } catch (err) {
      showToast('Failed to export report: ' + (err instanceof Error ? err.message : String(err)), true);
    }
  };

  if (!financialAccess) return <div className="rounded-xl border border-[var(--border)] p-6">Payments and balances cover the whole estate. Your account can view attendance and reports for assigned farms.</div>;

  return (
    <div className="space-y-6">
      {/* 1. Header (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Payments
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            Wage tracking and payout history.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={handleExportPaymentsExcel}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm sm:text-base border-2 border-[#465624] shadow-xs transition-all cursor-pointer active:scale-95"
          >
            Export Payments (Excel)
          </button>
        </div>
      </div>

      <h2 className="text-lg font-bold text-[var(--text-strong)]">Worker Wage Balances ({filteredWorkers.length})</h2>

      {/* 2. Search Bar Pill */}
      <div className="relative">
        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-lg text-[#6B7057] pointer-events-none">
          🔍
        </span>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search worker by name..."
          className="w-full pl-12 pr-6 py-3 sm:py-3.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-sm sm:text-base text-[#242817] placeholder:text-[#94A39B] outline-none focus:outline-none focus:border-[#596B2F] focus:ring-1 focus:ring-[#596B2F]/20 shadow-xs"
        />
      </div>

      {/* 3. Table Card */}
        <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl overflow-hidden shadow-xs min-w-0">
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-[#EFEFD8] border-b border-[#D9D9B8] text-[#555] uppercase text-[11px] font-bold tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">WORKER NAME</th>
                  <th className="py-3.5 px-4">Wages</th>
                  <th className="py-3.5 px-4">DAYS WORKED</th>
                  {showHoursColumn && <th className="py-3.5 px-4">HOURS WORKED</th>}
                  <th className="py-3.5 px-4">EARNED</th>
                  <th className="py-3.5 px-4">PAID</th>
                  <th className="py-3.5 px-4">LOANS</th>
                  <th className="py-3.5 px-4">PENDING</th>
                  <th className="py-3.5 px-4 text-center">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D9D9B8]">
                {loading ? (
                  <tr>
                    <td colSpan={showHoursColumn ? 9 : 8} className="py-12 text-center text-[#6B7057]">
                      <div className="w-8 h-8 mx-auto border-3 border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin" />
                    </td>
                  </tr>
                ) : filteredWorkers.length === 0 ? (
                  <tr>
                    <td colSpan={showHoursColumn ? 9 : 8} className="py-12 text-center text-[#6B7057] text-sm">
                      {searchQuery ? '🔍 No workers found matching your search.' : 'No worker wage records found.'}
                    </td>
                  </tr>
                ) : (
                  filteredWorkers.map((worker) => {
                    const st = workerStats[worker.id] || { daysWorked: 0, earned: 0 };
                    const earned = st.earned;
                    const daysWorked = st.daysWorked;
                    const paid = Number(worker.paid_amount) || 0;
                    const loan = Number(worker.loan_amount) || 0;
                    const pendingWage = Math.max(0, earned - paid);
                    const hoursWorked = st.hoursWorked || 0;
                    const rate = rateAt(worker, localDateString());
                    const pending = pendingWage;

                    return (
                      <tr key={worker.id} className="hover:bg-[#F9F7E8] transition-colors">
                        <td className="py-4 px-4 font-bold text-[#242817]">{worker.name}</td>
                        <td className="py-4 px-4 font-semibold text-[#242817]">₹{rate.employment_type === 'hourly' ? `${rate.hourly_rate}/hour` : `${rate.daily_wage}/day`}</td>
                        <td className="py-4 px-4 font-semibold text-[#242817]">{daysWorked}</td>
                        {showHoursColumn && <td className="py-4 px-4 text-[#6B7057]">{showWorkerHours(worker) ? hoursWorked : '—'}</td>}
                        <td className="py-4 px-4 font-semibold text-[#242817]">₹{earned}</td>
                        <td className="py-4 px-4 font-semibold text-emerald-700">₹{paid}</td>
                        <td className="py-4 px-4 font-semibold text-amber-700">₹{loan}</td>
                        <td className="py-4 px-4 font-bold text-[#D97706]">₹{pending}</td>
                        <td className="py-4 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handleOpenPayModal(worker, 'wage')}
                              className="px-4 py-1.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white text-xs font-bold shadow-xs cursor-pointer active:scale-95"
                            >
                              Pay
                            </button>
                            <button
                              onClick={() => handleOpenPayModal(worker, 'advance_loan')}
                              className="px-4 py-1.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] hover:bg-[#EFEFD8] text-xs font-bold shadow-xs cursor-pointer active:scale-95"
                            >
                              Loan
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

      {/* Record Payment / Loan Modal */}
      <Modal
        isOpen={isPayModalOpen}
        onClose={() => { if (!paymentInFlight.current) setIsPayModalOpen(false); }}
        title={paymentType === 'wage' ? `Record Payout: ${selectedWorker?.name}` : `Advance Loan: ${selectedWorker?.name}`}
      >
        <form onSubmit={handleRecordPayment} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Payment Type
            </label>
            <select
              value={paymentType}
              disabled={submitting}
              onChange={(e) => setPaymentType(e.target.value as PaymentType)}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817]"
            >
              <option value="wage">Wage Settlement</option>
              <option value="advance_loan">Advance Loan</option>
              <option value="settlement">Full Settlement</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Amount (₹) *
            </label>
            <input
              type="number"
              min="0.01"
              max="1000000000"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 1500"
              required
              disabled={submitting}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Date
            </label>
            <input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              required
              disabled={submitting}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              maxLength={2000}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Weekly settlement or festival advance"
              disabled={submitting}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8] mt-6">
            <button
              type="button"
              onClick={() => setIsPayModalOpen(false)}
              disabled={submitting}
              className="px-5 py-2.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] font-bold text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2.5 rounded-full bg-[#596B2F] text-white font-bold text-sm shadow-xs"
            >
              {submitting ? 'Saving...' : 'Record Payment'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
