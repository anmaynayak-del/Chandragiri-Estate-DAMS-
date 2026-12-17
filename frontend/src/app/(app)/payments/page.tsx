'use client';

import React, { useEffect, useState, useCallback, useRef, useLayoutEffect } from 'react';
import { useToast } from '../../../context/ToastContext';
import { api, request } from '../../../lib/api';
import { Payment, Worker, PaymentType, AttendanceRecord } from '../../../types';
import Modal from '../../../components/Modal';
import DateInput from '../../../components/DateInput';
import { downloadWorkbook } from '../../../lib/lazyExports';
import { useRefreshOnFocus } from '../../../lib/useRefreshOnFocus';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY, localDateString } from '../../../lib/dates';
import { workerAttendanceTotals, workerPendingUnits } from '../../../lib/attendanceTotals';
import { money, rateAt } from '../../../lib/wages';
import { useI18n } from '../../../context/I18nContext';
import { useAuth } from '../../../context/AuthContext';
import { canViewPayments } from '../../../lib/access';
import { pendingPaymentId, finishPaymentAttempt, PaymentDraft } from '../../../lib/paymentAttempts';

export default function PaymentsPage() {
  const { showToast } = useToast();
  const { user } = useAuth();
  const financialAccess = canViewPayments(user);
  const { t } = useI18n();
  const [cardMode, setCardMode] = useState(false);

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
  const [paymentError, setPaymentError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const paymentInFlight = useRef(false);
  const fetching = useRef(false);
  const refreshPending = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => setPaymentDate(localDateString()), []);
  useLayoutEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const update = () => setCardMode(!desktop.matches);
    update();
    desktop.addEventListener('change', update);
    return () => desktop.removeEventListener('change', update);
  }, []);

  const fetchData = useCallback(async () => {
    if (fetching.current) { refreshPending.current = true; return; }
    fetching.current = true; setRefreshing(true);
    try {
      do {
        refreshPending.current = false;
        const snapshot = financialAccess
          ? await api.getPaymentsSnapshot()
          : { ...await api.getWorkers(), payments: [], attendanceRecords: [] };
        setWorkers(snapshot.workers);
        setPayments(snapshot.payments);
        setAttendanceRecords(snapshot.attendanceRecords); setLoadError(false);
      } while (refreshPending.current);
    } catch {
      setLoadError(true);
      showToast('Payments could not be loaded. Check your connection and try again.', true);
    } finally {
      fetching.current = false; setRefreshing(false); setLoading(false);
    }
  }, [showToast, financialAccess]);
  useRefreshOnFocus(fetchData);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Compute earned wages and days worked per worker from actual attendance records
  const workerStats = React.useMemo(() => workerAttendanceTotals(workers, attendanceRecords), [attendanceRecords, workers]);

  const pendingUnits = React.useMemo(() => workerPendingUnits(workers, attendanceRecords), [workers, attendanceRecords]);

  const handleOpenPayModal = (worker: Worker, type: PaymentType = 'wage') => {
    setSelectedWorker(worker);
    setPaymentError('');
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
      const message = 'Enter a positive amount with at most two decimal places';
      setPaymentError(message);
      showToast(message, true);
      return;
    }

    const draft: PaymentDraft = { worker_id: selectedWorker.id, amount: numericAmount, type: paymentType, date: paymentDate, notes: notes.trim() || undefined };
    let requestId = '';
    paymentInFlight.current = true;
    setSubmitting(true);
    setPaymentError('');
    try {
      requestId = pendingPaymentId(user.id, draft);
      await api.recordPayment({ ...draft, request_id: requestId });
      finishPaymentAttempt(user.id, draft, requestId);
      showToast(`Recorded ${paymentType} payment of ₹${amount} for ${selectedWorker.name}`);
      setIsPayModalOpen(false);
      fetchData();
    } catch (err) {
      if (err instanceof Error && 'status' in err && [400, 403, 404, 409].includes(Number(err.status))) finishPaymentAttempt(user.id, draft, requestId);
      const message = (err instanceof Error && err.message) || 'Failed to record payment';
      setPaymentError(message);
      showToast(message, true);
    } finally {
      paymentInFlight.current = false;
      setSubmitting(false);
    }
  };

  const filteredWorkers = React.useMemo(() => workers.filter((worker) =>
    worker.name.toLowerCase().includes(searchQuery.toLowerCase())
  ), [workers, searchQuery]);
  const workerBalance = (worker: Worker, date: string) => {
    const earned = workerStats[worker.id]?.earned || 0;
    const paid = Number(worker.paid_amount) || 0;
    return {
      earned, paid, pending: money(Math.max(0, earned - paid)), loan: Number(worker.loan_amount) || 0,
      daysPending: pendingUnits[worker.id]?.daysPending || 0,
      hoursPending: pendingUnits[worker.id]?.hoursPending || 0,
      rate: rateAt(worker, date),
    };
  };
  const today = localDateString();
  const showHoursColumn = financialAccess && filteredWorkers.some(worker => (pendingUnits[worker.id]?.hoursPending || 0) > 0);
  const balanceColumnCount = financialAccess ? (showHoursColumn ? 9 : 8) : 5;

  const handleExportPaymentsExcel = async () => {
    try {
      const { changes } = await request<{ changes: { description: string; created_at: number; username: string }[] }>('/workers/changes');
      const notices = changes.map((change) => `${formatDateTimeDDMMYYYY(change.created_at)} | ${change.description} | By ${change.username}`);
      const exportHoursColumn = workers.some((worker) => (workerStats[worker.id]?.hoursWorked || 0) > 0);
      const balancesData = workers.map((w) => {
        const { paid, loan, pending, rate, daysPending, hoursPending, earned } = workerBalance(w, today);
        return {
          Worker: w.name,
          Role: w.role,
          'Current Rate (INR)': rate.employment_type === 'hourly' ? `${rate.hourly_rate}/hour` : `${rate.daily_wage}/day`,
          'Days Pending (approx.)': daysPending,
          'Total Days Worked': workerStats[w.id]?.daysWorked || 0,
          ...(exportHoursColumn ? { 'Hours Pending (approx.)': hoursPending, 'Total Hours Worked': workerStats[w.id]?.hoursWorked || 0 } : {}),
          'Total Earned (₹)': earned,
          'Total Paid (₹)': paid,
          'Active Loans (₹)': loan,
          'Pending Wages (₹)': pending,
        };
      });
      const transactionsData = payments.map((p) => {
        const workerName = p.worker?.name || workers.find((w) => w.id === p.worker_id)?.name || 'Unknown';
        return {
          Date: formatDateDDMMYYYY(p.date),
          Worker: workerName,
          Type: p.type === 'wage' ? 'Wage Settlement' : p.type === 'advance_loan' ? 'Advance Loan' : 'Full Settlement',
          'Amount (₹)': p.amount,
          Notes: p.notes || '',
          'Recorded By': p.recorded_by || 'Admin',
        };
      });
      const dateStr = formatDateDDMMYYYY(localDateString());
      await downloadWorkbook(`Chandragiri_Payments_Report_${dateStr}.xlsx`, { 'Worker Balances': balancesData, Transactions: transactionsData }, notices);
      showToast('Payments report exported to Excel');
    } catch (err) {
      showToast('Failed to export report: ' + (err instanceof Error ? err.message : String(err)), true);
    }
  };

  const paymentActions = (worker: Worker, mobile = false) => (
    <div className={mobile ? 'flex flex-wrap items-center gap-2' : 'flex items-center justify-center gap-2'}>
      <button
        type="button"
        onClick={() => handleOpenPayModal(worker, 'wage')}
        className={mobile ? 'min-h-11 rounded-full bg-[var(--primary)] px-5 text-sm font-bold text-[var(--primary-foreground)]' : 'px-4 py-1.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white text-xs font-bold shadow-xs cursor-pointer active:scale-95'}
      >
        {mobile ? t('payments.pay') : 'Pay'}
      </button>
      <button
        type="button"
        onClick={() => handleOpenPayModal(worker, 'advance_loan')}
        className={mobile ? 'min-h-11 rounded-full border border-[var(--border)] px-4 text-sm font-semibold text-[var(--text-strong)]' : 'px-4 py-1.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] hover:bg-[#EFEFD8] text-xs font-bold shadow-xs cursor-pointer active:scale-95'}
      >
        {mobile ? t('payments.loanAction') : 'Loan'}
      </button>
      {mobile && !worker.archived_at && (
        <a href={`/workers/?edit=${encodeURIComponent(worker.id)}`} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold text-[var(--text-strong)] underline">
          {t('common.edit')}
        </a>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* 1. Header (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Payments
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            {financialAccess ? 'Wage tracking and payout history.' : 'Record wage payments, advances and loan repayments.'}
          </p>
        </div>

        {financialAccess && <div className="flex items-center gap-3">
          <button
            onClick={handleExportPaymentsExcel}
            disabled={loading || refreshing || loadError}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm sm:text-base border-2 border-[#465624] shadow-xs transition-all cursor-pointer active:scale-95"
          >
            Export Payments (Excel)
          </button>
        </div>}
      </div>

      {loadError && <p role="alert" className="text-red-800">The latest payment data could not be loaded. <button type="button" onClick={() => void fetchData()} className="underline">Retry</button></p>}
      <p role="status" className="min-h-5 text-xs text-[#6B7057]">{refreshing && !loading ? 'Updating balances...' : financialAccess && 'Pending days and hours are approximate unpaid work, with payments applied to the oldest earnings at their historical wage rates. Loans are separate.'}</p>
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

      <div className="min-w-0">
        {cardMode ? (
          loading ? <p role="status" className="py-8 text-center">{t('common.loading')}</p> :
          filteredWorkers.length === 0 ? <p className="py-8 text-center">{searchQuery ? t('payments.noMatches') : t('payments.noWorkers')}</p> :
          <ul className="grid gap-3">
            {filteredWorkers.map(worker => {
              const { earned, paid, loan, pending, daysPending, hoursPending, rate } = workerBalance(worker, today);
              const hourly = rate.employment_type === 'hourly';
              return (
                <li key={worker.id} data-payment-worker={worker.id} className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text-strong)] shadow-xs [overflow-wrap:anywhere]">
                  <h3 className="text-base font-bold">{worker.name}</h3>
                  <p className="mt-0.5 text-sm text-[var(--text-muted)]">{rate.role} · ₹{hourly ? rate.hourly_rate : rate.daily_wage} {t(hourly ? 'payments.perHour' : 'payments.perDay')}</p>
                  <dl className="my-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                    {financialAccess && <>
                      <div><dt className="text-[var(--text-muted)]">{t('payments.unpaidBalance')}</dt><dd className="text-xl font-bold tabular-nums">₹{pending}</dd></div>
                      <div>
                        {(!hourly || daysPending > 0) && <><dt className="text-[var(--text-muted)]">{t('payments.daysPending')}</dt><dd className="font-semibold">{daysPending}</dd></>}
                        {hoursPending > 0 && <><dt className="text-[var(--text-muted)]">{t('payments.hoursPending')}</dt><dd className="font-semibold">{hoursPending}</dd></>}
                      </div>
                      <div><dt className="text-[var(--text-muted)]">{t('payments.earned')}</dt><dd className="font-semibold tabular-nums">₹{earned}</dd></div>
                    </>}
                    <div><dt className="text-[var(--text-muted)]">{t('payments.paid')}</dt><dd className="font-semibold tabular-nums">₹{paid}</dd></div>
                    <div><dt className="text-[var(--text-muted)]">{t('payments.loans')}</dt><dd className="font-semibold tabular-nums">₹{loan}</dd></div>
                  </dl>
                  {paymentActions(worker, true)}
                </li>
              );
            })}
          </ul>
        ) : (
        <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl overflow-hidden shadow-xs min-w-0">
          <div className="overflow-x-auto overscroll-x-contain">
            <table className={`w-full text-left text-sm ${financialAccess ? 'min-w-[720px]' : 'min-w-[520px]'}`}>
              <thead className="bg-[#EFEFD8] border-b border-[#D9D9B8] text-[#555] uppercase text-[11px] font-bold tracking-wider">
                <tr>
                  <th className="py-3.5 px-4">WORKER NAME</th>
                  <th className="py-3.5 px-4">Wages</th>
                  {financialAccess && <th className="py-3.5 px-4">DAYS PENDING ≈</th>}
                  {showHoursColumn && <th className="py-3.5 px-4">HOURS PENDING ≈</th>}
                  {financialAccess && <th className="py-3.5 px-4">EARNED</th>}
                  <th className="py-3.5 px-4">PAID</th>
                  <th className="py-3.5 px-4">LOANS</th>
                  {financialAccess && <th className="py-3.5 px-4">PENDING</th>}
                  <th className="py-3.5 px-4 text-center">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D9D9B8]">
                {loading ? (
                  <tr>
                    <td colSpan={balanceColumnCount} className="py-12 text-center text-[#6B7057]">
                      <div className="w-8 h-8 mx-auto border-3 border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin" />
                    </td>
                  </tr>
                ) : filteredWorkers.length === 0 ? (
                  <tr>
                    <td colSpan={balanceColumnCount} className="py-12 text-center text-[#6B7057] text-sm">
                      {searchQuery ? '🔍 No workers found matching your search.' : 'No worker wage records found.'}
                    </td>
                  </tr>
                ) : (
                  filteredWorkers.map((worker) => {
                    const { earned, paid, loan, pending, daysPending, hoursPending, rate } = workerBalance(worker, today);

                    return (
                      <tr key={worker.id} className="hover:bg-[#F9F7E8] transition-colors">
                        <td className="py-4 px-4 font-bold text-[#242817]">{worker.name}</td>
                        <td className="py-4 px-4 font-semibold text-[#242817]">₹{rate.employment_type === 'hourly' ? `${rate.hourly_rate}/hour` : `${rate.daily_wage}/day`}</td>
                        {financialAccess && <td className="py-4 px-4 font-semibold text-[#242817]">{daysPending}</td>}
                        {showHoursColumn && <td className="py-4 px-4 text-[#6B7057]">{hoursPending > 0 ? hoursPending : '—'}</td>}
                        {financialAccess && <td className="py-4 px-4 font-semibold text-[#242817]">₹{earned}</td>}
                        <td className="py-4 px-4 font-semibold text-emerald-700">₹{paid}</td>
                        <td className="py-4 px-4 font-semibold text-amber-700">₹{loan}</td>
                        {financialAccess && <td className="py-4 px-4 font-bold text-[#D97706]">₹{pending}</td>}
                        <td className="py-4 px-4 text-center">
                          {paymentActions(worker)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        )}
      </div>

      {/* Record Payment / Loan Modal */}
      <Modal
        isOpen={isPayModalOpen}
        fitVisualViewport={cardMode}
        onClose={() => { if (!paymentInFlight.current) setIsPayModalOpen(false); }}
        title={`${paymentType === 'wage' ? 'Record Payout' : paymentType === 'advance_loan' ? 'Advance Loan' : 'Loan Repayment'}: ${selectedWorker?.name}`}
      >
        <form onSubmit={handleRecordPayment} className={cardMode ? 'space-y-4 [&_input]:min-w-0 [&_input]:text-base [&_select]:text-base' : 'space-y-4'}>
          {paymentError && <p role="alert" className="break-words text-sm font-semibold text-[var(--danger)]">{paymentError}</p>}
          <div>
            <label htmlFor="payment-type" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Payment Type
            </label>
            <select
              id="payment-type"
              value={paymentType}
              disabled={submitting}
              onChange={(e) => setPaymentType(e.target.value as PaymentType)}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817]"
            >
              <option value="wage">Wage Settlement</option>
              <option value="advance_loan">Advance Loan</option>
              <option value="settlement">Loan Repayment</option>
            </select>
          </div>

          <div>
            <label htmlFor="payment-amount" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Amount (₹) *
            </label>
            <input
              id="payment-amount"
              type="number"
              inputMode="decimal"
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
            <label htmlFor="payment-date" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Date
            </label>
            <DateInput
              id="payment-date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              required
              disabled={submitting}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div>
            <label htmlFor="payment-notes" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Notes (Optional)
            </label>
            <input
              type="text"
              id="payment-notes"
              value={notes}
              maxLength={2000}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Weekly settlement or festival advance"
              disabled={submitting}
              className="w-full px-4 py-2.5 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div className={cardMode ? 'flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] pt-3 [&_button]:min-h-11' : 'flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8] mt-6'}>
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
