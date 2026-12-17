'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Search, Edit2, Archive } from 'lucide-react';
import { useToast } from '../../../context/ToastContext';
import { api } from '../../../lib/api';
import { Worker } from '../../../types';
import Modal from '../../../components/Modal';
import DateInput from '../../../components/DateInput';
import { useAuth } from '../../../context/AuthContext';
import { canAddWorkers } from '../../../lib/access';
import { formatDateDDMMYYYY, localDateString } from '../../../lib/dates';
import { rateAt, wageHistory, rateDescription } from '../../../lib/wages';

export default function WorkersPage() {
  const { showToast } = useToast();
  const { isAdmin, user } = useAuth();
  const [showArchived, setShowArchived] = useState(false);

  const [workers, setWorkers] = useState<Worker[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingWorker, setEditingWorker] = useState<Worker | null>(null);
  const [name, setName] = useState('');
  const [gender, setGender] = useState<NonNullable<Worker['gender']> | ''>('');
  const [role, setRole] = useState('Field Worker');
  const [employmentType, setEmploymentType] = useState<'daily' | 'hourly'>('daily');
  const [hourlyRate, setHourlyRate] = useState('0');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [dailyWage, setDailyWage] = useState('500');
  const [overtimeCharge, setOvertimeCharge] = useState('80');
  const [phone, setPhone] = useState('');
  const [loanAmount, setLoanAmount] = useState('0');
  const [paidAmount, setPaidAmount] = useState('0');
  const [conflict, setConflict] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const savePending = useRef(false);

  const requestedEdit = useRef(false);

  const fetchWorkers = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await api.getWorkers(isAdmin);
      setWorkers(res.workers || []);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchWorkers();
  }, [fetchWorkers]);

  const handleOpenCreateModal = () => {
    setEditingWorker(null);
    setName('');
    setGender('');
    setRole('Field Worker');
    setEmploymentType('daily'); setHourlyRate('0'); setEffectiveFrom(localDateString());
    setDailyWage('500');
    setOvertimeCharge('80');
    setPhone('');
    setLoanAmount('0');
    setPaidAmount('0'); setConflict(false);
    setIsActive(true);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = useCallback((worker: Worker) => {
    setEditingWorker(worker);
    setName(worker.name);
    setGender(worker.gender || '');
    setRole(worker.role || 'Field Worker');
    setEmploymentType(worker.employment_type || 'daily'); setHourlyRate(String(worker.hourly_rate ?? 0)); setEffectiveFrom(localDateString());
    setDailyWage(String(worker.daily_wage ?? 500));
    setOvertimeCharge(String(worker.overtime_charge ?? 80));
    setPhone(worker.phone || '');
    setLoanAmount(String(worker.loan_amount || 0));
    setPaidAmount(String(worker.paid_amount || 0)); setConflict(false);
    setIsActive(worker.is_active !== false);
    setIsModalOpen(true);
  }, []);

  useEffect(() => {
    if (loading || loadError || requestedEdit.current) return;
    requestedEdit.current = true;
    const id = new URLSearchParams(window.location.search).get('edit');
    if (!id) return;
    window.history.replaceState(null, '', window.location.pathname);
    const worker = workers.find(candidate => candidate.id === id && !candidate.archived_at);
    if (worker) handleOpenEditModal(worker);
    else showToast('This worker is no longer available for editing.', true);
  }, [loading, loadError, workers, handleOpenEditModal, showToast]);

  const handleSaveWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savePending.current || submitting || conflict) return;
    if (!name.trim()) {
      showToast('Worker name is required', true);
      return;
    }

    savePending.current = true;
    setSubmitting(true);
    try {
      const payload: Partial<Worker> = {
        name: name.trim(),
        gender: gender || null,
        role: role.trim() || 'Field Worker',
        employment_type: employmentType, hourly_rate: Number(hourlyRate), effective_from: effectiveFrom,
        ...(editingWorker ? { expected_updated_at: editingWorker.updated_at ?? 0 } : {}),
        daily_wage: dailyWage.trim() === '' ? 500 : Number(dailyWage),
        overtime_charge: employmentType === 'hourly' || overtimeCharge.trim() === '' ? 0 : Number(overtimeCharge),
        phone: phone.trim() || null,
        ...((editingWorker === null || Number(loanAmount) !== editingWorker.loan_amount)
          ? { loan_amount: Number(loanAmount) || 0 }
          : {}),
        ...((editingWorker === null || Number(paidAmount) !== editingWorker.paid_amount)
          ? { paid_amount: Number(paidAmount) || 0 }
          : {}),
        is_active: isActive,
      };

      if (editingWorker) {
        await api.updateWorker(editingWorker.id, payload);
        showToast('Worker updated successfully');
      } else {
        await api.createWorker(payload);
        showToast('Worker added successfully');
      }
      setIsModalOpen(false);
      fetchWorkers();
    } catch (err) {
      if ((err as { status?: number })?.status === 409) setConflict(true);
      showToast((err instanceof Error && err.message) || 'Failed to save worker', true);
    } finally {
      savePending.current = false;
      setSubmitting(false);
    }
  };

  const reloadWorkerDetails = async () => {
    if (!editingWorker || !window.confirm('Reload the latest worker details? Your unsaved changes in this form will be replaced.')) return;
    setSubmitting(true);
    try {
      const res = await api.getWorkers(isAdmin);
      setWorkers(res.workers || []);
      const latest = res.workers.find((worker) => worker.id === editingWorker.id && !worker.archived_at);
      if (latest) handleOpenEditModal(latest);
      else { setIsModalOpen(false); showToast('This worker is no longer available for editing.', true); }
    } catch (error) { showToast(error instanceof Error ? error.message : 'Worker details could not be reloaded', true); }
    finally { setSubmitting(false); }
  };

  const handleDeleteWorker = async (id: string, workerName: string) => {
    if (!window.confirm(`Archive '${workerName}'? Their attendance and payment history will be kept.`)) return;
    try {
      await api.deleteWorker(id);
      showToast(`Worker '${workerName}' archived; history retained`);
      fetchWorkers();
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to archive worker', true);
    }
  };

  const handleRestoreWorker = async (worker: Worker) => {
    try { await api.updateWorker(worker.id, { archived: false }); showToast('Worker restored'); await fetchWorkers(); }
    catch (error) { showToast(error instanceof Error ? error.message : 'Worker could not be restored', true); }
  };
  const filteredWorkers = workers.filter((worker) => showArchived ? Boolean(worker.archived_at) : !worker.archived_at).filter(
    (w) =>
      w.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (w.role && w.role.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  return (
    <div className="space-y-6">
      {/* Header Row (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Workforce
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            Manage personnel and crew details.
          </p>
        </div>

        {canAddWorkers(user) && <div>
          <button
            onClick={handleOpenCreateModal}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#596B2F] hover:bg-[#465624] text-white font-bold text-sm sm:text-base border-2 border-[#465624] shadow-xs transition-all cursor-pointer flex items-center gap-2 active:scale-95"
          >
            <span>+ Add Worker</span>
          </button>
        </div>}
      </div>

      {/* Pill Search Bar */}
      <div className="relative w-full">
        <Search className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 text-cyan-600" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search workers by name or role..."
          className="w-full pl-12 pr-6 py-3 sm:py-3.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-sm sm:text-base text-[#242817] placeholder:text-[#94A39B] outline-none focus:outline-none focus:border-[#596B2F] focus:ring-1 focus:ring-[#596B2F]/20 shadow-xs"
        />
      </div>

      {isAdmin && <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />Show archived workers</label>}
      {/* Workers List / Table */}
      {loadError ? (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">Worker details could not be loaded. Please try again.<button type="button" onClick={() => void fetchWorkers()} className="ml-3 font-bold underline">Retry</button></div>
      ) : loading ? (
        <div className="flex justify-center py-16">
          <div className="w-10 h-10 border-4 border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin" />
        </div>
      ) : filteredWorkers.length === 0 ? (
        <div className="py-16 text-center text-[#6B7057]">
          {searchQuery ? 'No workers match your search.' : showArchived ? 'No archived workers.' : 'No workers found.'}
        </div>
      ) : (
        <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl overflow-hidden shadow-xs min-w-0">
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[620px] text-left text-sm">
              <thead className="bg-[#EFEFD8] border-b border-[#D9D9B8] text-[#6B7057] uppercase text-xs tracking-wider">
                <tr>
                  <th className="py-3 px-5 font-bold">Worker</th>
                  <th className="py-3 px-5 font-bold">Gender</th>
                  <th className="py-3 px-5 font-bold">Role</th>
                  <th className="py-3 px-5 font-bold">Wages</th>
                  <th className="py-3 px-5 font-bold">Overtime Rate</th>
                  <th className="py-3 px-5 font-bold">Active Loan</th>
                  <th className="py-3 px-5 font-bold text-center">Status</th>
                  <th className="py-3 px-5 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D9D9B8]">
                {filteredWorkers.map((worker) => (
                  <tr key={worker.id} className="hover:bg-[#EFEFD8]/50 transition-colors">
                    <td className="py-3.5 px-5 font-bold text-[#242817]">{worker.name}</td>
                    <td className="py-3.5 px-5 text-[#6B7057]">{worker.gender === 'prefer_not_to_say' ? 'Prefer not to say' : worker.gender ? worker.gender.charAt(0).toUpperCase() + worker.gender.slice(1) : 'Not specified'}</td>
                    <td className="py-3.5 px-5 text-[#6B7057]">{rateAt(worker, localDateString()).role}<span className="block text-xs">{rateAt(worker, localDateString()).employment_type === 'hourly' ? 'Hourly worker' : 'Daily worker'}</span></td>
                    <td className="py-3.5 px-5 font-bold text-[#242817]">₹{rateAt(worker, localDateString()).employment_type === 'hourly' ? `${rateAt(worker, localDateString()).hourly_rate}/hour` : `${rateAt(worker, localDateString()).daily_wage}/day`}</td>
                    <td className="py-3.5 px-5 text-[#3E452B]">₹{rateAt(worker, localDateString()).employment_type === 'hourly' ? 'N/A' : rateAt(worker, localDateString()).overtime_charge}</td>
                    <td className="py-3.5 px-5 text-[#D97706] font-bold">₹{worker.loan_amount}</td>
                    <td className="py-3.5 px-5 text-center">
                      {!worker.archived_at && worker.is_active !== false ? (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                          Active
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#EFEFD8] text-[#6B7057]">
                          {worker.archived_at ? 'Archived' : 'Inactive'}
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      {worker.archived_at ? isAdmin && <button type="button" onClick={() => void handleRestoreWorker(worker)} className="rounded-full border border-[#596B2F] px-3 py-1.5 font-bold text-[#596B2F]">Restore</button> : <div className="flex items-center justify-end gap-2">
                        <button type="button" aria-label={`Edit ${worker.name}`} onClick={() => handleOpenEditModal(worker)} className="flex items-center gap-1.5 rounded-full border border-[#D9D9B8] px-3 py-2 font-semibold text-[#596B2F]"><Edit2 className="w-4 h-4" />Edit</button>
                        {isAdmin && <button type="button" aria-label={`Archive ${worker.name}`} onClick={() => void handleDeleteWorker(worker.id, worker.name)} className="p-2 text-amber-700"><Archive className="w-4 h-4" /></button>}
                      </div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add / Edit Worker Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { if (!submitting) setIsModalOpen(false); }}
        title={editingWorker ? 'Edit Worker' : 'Add New Worker'}
      >
        <form onSubmit={handleSaveWorker} className="space-y-4">
          {conflict && <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">This worker changed while the form was open. Reload the latest details before saving.<button type="button" disabled={submitting} onClick={() => void reloadWorkerDetails()} className="mt-2 block font-bold underline">Reload worker details</button></div>}
          <div>
            <label htmlFor="worker-name" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
              Full Name *
            </label>
            <input
              id="worker-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ramesh Kumar"
              required
              disabled={submitting}
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>

          <div>
            <label htmlFor="worker-gender" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">Gender</label>
            <select id="worker-gender" value={gender} onChange={(event) => setGender(event.target.value as typeof gender)} disabled={submitting} className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817]">
              <option value="">Not specified</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option><option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                Worker basis
              </label>
              <select aria-label="Worker basis" value={employmentType} disabled={submitting} onChange={(e) => { const basis = e.target.value as 'daily' | 'hourly'; setEmploymentType(basis); setRole(basis === 'hourly' ? 'Weed Cutter' : 'Field Worker'); }} className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817]">
                <option value="daily">Daily worker</option><option value="hourly">Hourly basis worker</option>
              </select>
            </div>
            <div>
              <label htmlFor="worker-phone" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                Phone Number
              </label>
              <input
                id="worker-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 9876543210"
                disabled={submitting}
                className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>
          </div>

          <div className={`grid grid-cols-1 ${employmentType === 'hourly' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-4`}>
            <div>
              <label htmlFor="worker-wage" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                {employmentType === 'hourly' ? 'Hourly Rate (INR/hour)' : 'Daily Wage (INR/day)'}
              </label>
              <input
                id="worker-wage"
                type="number"
                min="0"
                step="0.01" required disabled={submitting}
                value={employmentType === 'hourly' ? hourlyRate : dailyWage}
                onChange={(e) => employmentType === 'hourly' ? setHourlyRate(e.target.value) : setDailyWage(e.target.value)}
                className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>
            {employmentType === 'daily' && <div>
              <label htmlFor="worker-overtime-rate" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                Overtime Rate (₹)
              </label>
              <input
                type="number"
                id="worker-overtime-rate"
                inputMode="decimal"
                min="0"
                value={overtimeCharge}
                step="0.01" disabled={submitting}
                placeholder="0 — no overtime pay"
                onChange={(e) => setOvertimeCharge(e.target.value)}
                className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
              <p className="mt-1.5 text-xs text-[#6B7057]">Leave blank or enter 0 for no overtime pay.</p>
            </div>}
            <div>
              <label htmlFor="worker-loan" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">
                Loan Balance (₹)
              </label>
              <input
                id="worker-loan"
                type="number"
                min="0"
                value={loanAmount}
                step="0.01" disabled={submitting}
                onChange={(e) => setLoanAmount(e.target.value)}
                className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="worker-paid" className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-1.5">Paid wage balance (INR)</label>
            <input id="worker-paid" type="number" min="0" step="0.01" value={paidAmount} disabled={submitting} onChange={(event) => setPaidAmount(event.target.value)} className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm text-[#242817] outline-none focus:border-[#596B2F]" />
            <p className="mt-1.5 text-xs text-[#6B7057]">Balance corrections do not create payment records. Record new payments on the Payments page.</p>
          </div>

          <div>
            <label htmlFor="worker-role" className="block text-xs font-bold text-[#6B7057] uppercase mb-2">{employmentType === 'hourly' ? 'Work type' : 'Role'}</label>
            {employmentType === 'hourly' && <select aria-label="Hourly work type" value={['Weed Cutter', 'JCB'].includes(role) ? role : 'Other'} disabled={submitting} onChange={(e) => setRole(e.target.value === 'Other' ? '' : e.target.value)} className="w-full px-4 py-3 mb-2 border border-[#D9D9B8] rounded-xl bg-[#FFFDF2]"><option>Weed Cutter</option><option>JCB</option><option>Other</option></select>}
            {(employmentType === 'daily' || !['Weed Cutter', 'JCB'].includes(role)) && <input id="worker-role" aria-label="Role or other work type" value={role} onChange={(e) => setRole(e.target.value)} required disabled={submitting} placeholder="Enter work type" className="w-full px-4 py-3 border border-[#D9D9B8] rounded-xl bg-[#FFFDF2]" />}
          </div>

          {editingWorker && <div className="rounded-xl border border-[#D9D9B8] p-4 space-y-2">
            <label htmlFor="wage-effective-date" className="block font-bold text-sm">New rate / work type effective from</label>
            <DateInput id="wage-effective-date" required disabled={submitting} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} className="w-full border border-[#D9D9B8] rounded-xl px-4 py-2 bg-[#FFFDF2]" />
            <p className="text-xs text-[#6B7057]">Work before this date keeps its earlier rate. Work on or after this date uses the new rate. Choose the first day of the month for a monthly increase.</p>
            {wageHistory(editingWorker).length > 0 && <details className="text-sm"><summary className="cursor-pointer font-semibold">Wage history</summary>{wageHistory(editingWorker).filter((entry) => entry.effective_from !== '0001-01-01').map((entry, i) => <p key={i} className="mt-2">From {formatDateDDMMYYYY(entry.effective_from)}: {rateDescription(entry)}</p>)}</details>}
          </div>}

          <div className="flex items-center gap-3 p-3.5 bg-[#EFEFD8]/40 border border-[#D9D9B8] rounded-xl">
            <input
              type="checkbox"
              id="worker-is-active"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              disabled={submitting}
              className="w-4 h-4 text-[#596B2F] rounded focus:ring-[#596B2F] cursor-pointer"
            />
            <label htmlFor="worker-is-active" className="text-xs sm:text-sm font-semibold text-[#242817] cursor-pointer select-none">
              Active Workforce Member (Shows in daily attendance)
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8] mt-6">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              disabled={submitting}
              className="px-5 py-2.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] font-bold text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || conflict}
              className="px-6 py-2.5 rounded-full bg-[#596B2F] text-white font-bold text-sm shadow-xs"
            >
              {submitting ? 'Saving...' : 'Save Worker'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
