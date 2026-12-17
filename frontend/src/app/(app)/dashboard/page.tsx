'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from '../../../components/PageLink';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { api } from '../../../lib/api';
import { Farm, Worker, AuditLog, AttendanceRecord } from '../../../types';
import Modal from '../../../components/Modal';
import DateInput from '../../../components/DateInput';
import { downloadWorkbook } from '../../../lib/lazyExports';
import { useRefreshOnFocus } from '../../../lib/useRefreshOnFocus';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY, localDateString } from '../../../lib/dates';
import ExportDataWizard from '../../../components/ExportDataWizard';
import { workerAttendanceTotals } from '../../../lib/attendanceTotals';
import { canViewPayments } from '../../../lib/access';

export default function DashboardPage() {
  const { isAdmin, user } = useAuth();
  const { showToast } = useToast();

  const [farms, setFarms] = useState<Farm[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [statsLoaded, setStatsLoaded] = useState(false);
  const [statsError, setStatsError] = useState(false);
  const [lastBackupTime, setLastBackupTime] = useState<number | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // Admin Modals
  const [isDeleteRangeModalOpen, setIsDeleteRangeModalOpen] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const loadStats = useCallback(async () => {
    if (isAdmin) {
      void api.getLogs({ limit: 15 }).then((res) => setLogs(res.logs || []), () => setLogs([]));
    }
    try {
      const snapshot = await api.getDashboardSnapshot();
      setFarms(snapshot.farms);
      setWorkers(snapshot.workers);
      setAttendanceRecords(snapshot.attendanceRecords);
      setStatsLoaded(true);
      setStatsError(false);
    } catch {
      setStatsLoaded(false);
      setStatsError(true);
    }
  }, [isAdmin]);
  useRefreshOnFocus(loadStats);

  useEffect(() => {
    setCurrentTime(Date.now());
    const clock = setInterval(() => setCurrentTime(Date.now()), 60_000);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedBackup = localStorage.getItem('chandragiri_last_backup');
      if (savedBackup) {
        setLastBackupTime(Number(savedBackup));
      }
    }

    loadStats();
  }, [loadStats]);

  // Compute total pending payouts from actual attendance earnings minus paid amounts
  const totalPendingPayouts = React.useMemo(() => {
    const totals = workerAttendanceTotals(workers, attendanceRecords);

    return workers.reduce((sum, w) => {
      const earned = totals[w.id]?.earned || 0;
      const paid = Number(w.paid_amount) || 0;
      const pendingWage = Math.max(0, earned - paid);
      return sum + pendingWage;
    }, 0);
  }, [workers, attendanceRecords]);

  const exportGeneralExcel = async () => {
    try {
      const [freshFarms, freshWorkers] = await Promise.all([api.getFarms(), api.getWorkers()]);
      const workersData = freshWorkers.workers.map((w) => ({
        ID: w.id,
        Name: w.name,
        Role: w.role,
        'Worker Basis': w.employment_type || 'daily',
        'Daily Wage': w.daily_wage,
        'Hourly Rate': w.hourly_rate || 0,
        'Wage History': w.wage_history || '',
        'Overtime Charge': w.overtime_charge,
        Phone: w.phone || 'N/A',
        'Loan Amount': w.loan_amount,
        'Paid Amount': w.paid_amount,
        Status: w.is_active ? 'Active' : 'Inactive',
      }));
      const farmsData = freshFarms.farms.map((f) => ({
        ID: f.id,
        Name: f.name,
        Location: f.location || 'N/A',
      }));
      const dateStr = formatDateDDMMYYYY(localDateString());
      await downloadWorkbook(`Chandragiri_Data_Export_${dateStr}.xlsx`, { Workers: workersData, Farms: farmsData });

      const now = Date.now();
      localStorage.setItem('chandragiri_last_backup', String(now));
      setLastBackupTime(now);

      showToast('Excel report downloaded successfully');
    } catch (err) {
      showToast('Failed to export Excel report: ' + (err instanceof Error ? err.message : String(err)), true);
    }
  };

  const handleClearAllPayments = async () => {
    if (!window.confirm('ADMIN CONFIRMATION: Are you sure you want to clear all payment and wage transactions? This will also reset worker paid and loan balances.')) {
      return;
    }
    try {
      const res = await api.clearAllPayments();
      showToast(`All payment transactions cleared (${res.count} records removed)`);
      loadStats();
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to clear payments', true);
    }
  };

  const handleDeleteRange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startDate || !endDate) {
      showToast('Please select both start and end dates', true);
      return;
    }
    try {
      const res = await api.deletePaymentsRange(startDate, endDate);
      showToast(`Payment records between ${formatDateDDMMYYYY(startDate)} and ${formatDateDDMMYYYY(endDate)} deleted (${res.count} records)`);
      setIsDeleteRangeModalOpen(false);
      setStartDate('');
      setEndDate('');
      loadStats();
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to delete payment range', true);
    }
  };

  return (
    <div className="space-y-8">
      {/* 1. Header Row (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Dashboard Overview
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            Estate operations and quick metrics.
          </p>
        </div>

        <div className="flex w-full flex-col gap-2.5 min-[400px]:flex-row min-[400px]:flex-wrap sm:w-auto sm:gap-3">
          {isAdmin && (
            <Link
              href="/admin"
              className="inline-flex min-h-11 items-center justify-center text-center px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#FFFDF2] border-2 border-[#D9D9B8] text-[#242817] font-bold text-sm sm:text-base shadow-xs hover:bg-[#EFEFD8] transition-all active:scale-95"
            >
              Admin Panel
            </Link>
          )}
          <button
            onClick={() => setIsExportModalOpen(true)}
            className="inline-flex min-h-11 items-center justify-center text-center px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm sm:text-base border-2 border-[#465624] shadow-xs transition-all cursor-pointer active:scale-95"
          >
            Export Data (Excel)
          </button>
        </div>
      </div>

      {statsError && <p role="alert" className="text-red-700">Estate figures could not be loaded. Check your connection and try again.</p>}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* TOTAL FARMS */}
        <Link href="/farms" className="stat-card block cursor-pointer group hover:border-[#596B2F] transition-all">
          <h3 className="group-hover:text-[#596B2F] transition-colors">TOTAL FARMS</h3>
          <p className="stat-number">{statsLoaded ? farms.filter((farm) => !farm.archived_at).length : '…'}</p>
        </Link>

        {/* TOTAL WORKERS */}
        <Link href="/workers" className="stat-card block cursor-pointer group hover:border-[#596B2F] transition-all">
          <h3 className="group-hover:text-[#596B2F] transition-colors">TOTAL WORKERS</h3>
          <p className="stat-number">{statsLoaded ? workers.filter((worker) => !worker.archived_at).length : '…'}</p>
        </Link>

        {/* TOTAL PENDING PAYOUTS */}
        {canViewPayments(user) && <Link href="/payments" className="stat-card block cursor-pointer group hover:border-[#596B2F] transition-all">
          <h3 className="group-hover:text-[#596B2F] transition-colors">TOTAL PENDING PAYOUTS</h3>
          <p className="stat-number text-[#D97706]">
            {statsLoaded ? `₹${canViewPayments(user) ? totalPendingPayouts : 'Restricted'}` : '…'}
          </p>
        </Link>}
      </div>

      {/* 3. Monthly Backup Reminder Card (Matching Screenshot 1) */}
      {isAdmin && <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl p-7 shadow-xs">
        <h2 className="text-xl font-bold text-[#242817] mb-1.5">
          Monthly Estate Export Reminder
        </h2>
        <p className="text-sm text-[#3E452B] mb-5 leading-relaxed">
          Export worker and farm lists each month. For a full recovery, also back up the backend database.
        </p>

        {/* Dynamic Alert Banner */}
        {(() => {
          const daysSinceBackup = lastBackupTime
            ? Math.max(0, Math.floor((currentTime - lastBackupTime) / (1000 * 60 * 60 * 24)))
            : null;

          if (daysSinceBackup === null) {
            return (
              <div className="p-4 rounded-xl bg-[#FEF2F2] border border-[#FECACA] mb-6">
                <p className="font-bold text-sm text-[#DC2626]">First Export Needed</p>
                <p className="text-xs text-[#DC2626] mt-0.5">
                  No exports found yet. Download your first estate list.
                </p>
              </div>
            );
          }

          if (daysSinceBackup > 30) {
            return (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 mb-6">
                <p className="font-bold text-sm text-amber-900">Monthly Export Due</p>
                <p className="text-xs text-amber-800 mt-0.5">
                  Last export was created {daysSinceBackup} days ago. Download an updated estate list.
                </p>
              </div>
            );
          }

          return (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 mb-6">
              <p className="font-bold text-sm text-emerald-900">Estate List Up to Date</p>
              <p className="text-xs text-emerald-700 mt-0.5">
                Last export saved {daysSinceBackup === 0 ? 'today' : `${daysSinceBackup} day${daysSinceBackup > 1 ? 's' : ''} ago`} ({formatDateDDMMYYYY(lastBackupTime!)}).
              </p>
            </div>
          );
        })()}

        {/* Action Controls Row - Local Backup */}
        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 mb-3">
          <button
            onClick={exportGeneralExcel}
            className="px-5 py-2.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm shadow-xs cursor-pointer text-center active:scale-95 transition-all"
          >
            {lastBackupTime ? 'Export Estate List' : 'Create First Export'}
          </button>

        </div>

        {isAdmin && <Link href="/admin/" className="inline-block mt-3 rounded-full border border-[var(--border)] px-5 py-2.5 text-sm font-bold">Manage Google Sheets and daily backups</Link>}
      </div>}
      <Modal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        title="Export Data (Excel)"
        maxWidth="max-w-2xl"
      >
        <ExportDataWizard />
      </Modal>

      {/* 4. Admin-Only Action Buttons */}
      {isAdmin && (
        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 pt-2">
          <button
            onClick={handleClearAllPayments}
            className="px-5 py-2.5 sm:px-6 sm:py-3 rounded-full bg-[#B91C1C] hover:bg-[#991B1B] text-white font-bold text-sm shadow-xs transition-all cursor-pointer text-center active:scale-95"
          >
            Clear All Payments (Admin Only)
          </button>
          <button
            onClick={() => setIsDeleteRangeModalOpen(true)}
            className="px-5 py-2.5 sm:px-6 sm:py-3 rounded-full bg-[#FFFDF2] border border-[#596B2F] text-[#596B2F] hover:bg-[#EFEFD8] font-bold text-sm shadow-xs transition-all cursor-pointer text-center active:scale-95"
          >
            Delete Payments by Date Range
          </button>
        </div>
      )}

      {/* 5. Admin Real-Time Overview Command Center (Matching index.html lines 330-408) */}
      {isAdmin && (
        <div className="space-y-6 pt-4">
          <div className="grid grid-cols-1 gap-6">
            {/* Real-Time Activity & Audit Log */}
            <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl p-6 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-bold text-lg text-[#242817]">Audit Logs</h3>
                </div>
                <Link
                  href="/admin"
                  className="text-xs font-bold text-[#596B2F] hover:underline"
                >
                  View All &rarr;
                </Link>
              </div>

              <div className="h-64 overflow-y-auto bg-[#FAF8EE] border border-[#D9D9B8] rounded-xl p-3 space-y-2 text-xs">
                {logs.length === 0 ? (
                  <p className="text-center text-[#888] pt-12">No recent audit logs.</p>
                ) : (
                  logs.map((log) => (
                    <div
                      key={log.id}
                      className="p-2.5 rounded-lg bg-[#FFFDF2] border border-[#D9D9B8] flex flex-wrap items-center justify-between gap-2 break-words"
                    >
                      <div>
                        <span className="font-bold text-[#242817]">{log.username}</span>:{' '}
                        <span className="text-[#3E452B]">{log.action_description}</span>
                      </div>
                      <span className="text-[10px] text-[#888] shrink-0 ml-2">
                        {formatDateTimeDDMMYYYY(log.created_at)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>


          </div>
        </div>
      )}

      {/* Delete Range Modal */}
      <Modal
        isOpen={isDeleteRangeModalOpen}
        onClose={() => setIsDeleteRangeModalOpen(false)}
        title="Delete Payments by Date Range"
      >
        <form onSubmit={handleDeleteRange} className="space-y-4">
          <p className="text-xs text-[#6B7057]">
            Select start and end dates to clear payment logs within that window.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase mb-1">
                Start Date
              </label>
              <DateInput
                aria-label="Payment delete start date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
                className="w-full px-3 py-2 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-xs text-[#242817]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase mb-1">
                End Date
              </label>
              <DateInput
                aria-label="Payment delete end date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                required
                className="w-full px-3 py-2 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-xs text-[#242817]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8]">
            <button
              type="button"
              onClick={() => setIsDeleteRangeModalOpen(false)}
              className="px-4 py-2 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] font-bold text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-full bg-[#B91C1C] text-white font-bold text-xs shadow-xs"
            >
              Confirm Delete
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
