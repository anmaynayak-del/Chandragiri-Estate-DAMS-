'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useToast } from '../../../context/ToastContext';
import { useAuth } from '../../../context/AuthContext';
import { api } from '../../../lib/api';
import { Farm, Worker } from '../../../types';
import Modal from '../../../components/Modal';
import DateInput from '../../../components/DateInput';
import { downloadEstateReport } from '../../../lib/lazyExports';
import { formatDateDDMMYYYY, localDateString } from '../../../lib/dates';
import { rateAt, hoursFromStatus, validHoursStatus } from '../../../lib/wages';
import { AttendanceAutosave } from '../../../lib/attendanceAutosave';

export default function AttendancePage() {
  const { showToast } = useToast();
  const { isAdmin, user } = useAuth();
  const canRecord = isAdmin || user?.permissions?.record_attendance !== false;

  const [date, setDate] = useState('');
  const [farms, setFarms] = useState<Farm[]>([]);
  const [selectedFarmId, setSelectedFarmId] = useState<string>('');
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [attendanceMap, setAttendanceMap] = useState<Record<string, string>>({});
  const autosave = useRef<AttendanceAutosave | null>(null);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [setupLoading, setSetupLoading] = useState(true);
  const [setupError, setSetupError] = useState(false);
  const [setupRetry, setSetupRetry] = useState(0);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [dirty]);

  useEffect(() => setDate(localDateString()), []);

  // Clear Attendance Modal
  const [isClearModalOpen, setIsClearModalOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadFarmsAndWorkers() {
      setSetupLoading(true); setSetupError(false);
      try {
        const setup = await api.getAttendanceSetup();
        if (cancelled) return;
        setFarms(setup.farms);
        setWorkers(setup.workers);
      } catch {
        if (cancelled) return;
        setFarms([]);
        setWorkers([]);
        setSetupError(true);
        showToast('Farms and workers could not be loaded. Check your connection and try again.', true);
      } finally { if (!cancelled) setSetupLoading(false); }
    }
    void loadFarmsAndWorkers();
    return () => { cancelled = true; };
  }, [showToast, setupRetry]);

  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!selectedFarmId || !date) return;
    let cancelled = false;
    autosave.current?.stop();
    autosave.current = null;
    setLoading(true); setLoadError(false); setDirty(false); setAttendanceMap({}); setConflict(false); setSaveError(''); setSaving(false);
    void api.getAttendance({ date, farm_id: selectedFarmId }).then((result) => {
      if (cancelled) return;
      const saved = result.attendance?.[date]?.[selectedFarmId] || {};
      setAttendanceMap(saved);
      autosave.current = new AttendanceAutosave(saved, result.versions || {},
        (records, expected) => api.recordAttendance({ date, farm_id: selectedFarmId, records, expected }),
        (state) => { if (!cancelled) { setAttendanceMap(state.records); setDirty(state.dirty); setSaving(state.saving); setSaveError(state.error); setConflict(state.conflict); } });
    }).catch(() => { if (!cancelled) setLoadError(true); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; autosave.current?.stop(); autosave.current = null; };
  }, [date, selectedFarmId, retry]);

  const activeWorkers = workers.filter((w) => w.is_active !== false && !w.archived_at);
  const setStatus = (workerId: string, status: string) => {
    if (status.startsWith('H:') && !validHoursStatus(status)) {
      showToast('Enter hours from 0 to 24 with at most two decimal places.', true);
      return;
    }
    if (canRecord && !loading && !clearing) autosave.current?.set(workerId, status, status.startsWith('H:') ? 400 : 0);
  };

  const handleExportExcel = async () => {
    if (!selectedFarmId || !date) throw new Error('Select a farm and date first');
    if (dirty || saving) throw new Error('Wait for attendance to finish saving before exporting or deleting records');
    await downloadEstateReport({ start: date, end: date, farms: [selectedFarmId] });
  };

  const handleConfirmSaveAndDelete = async () => {
    if (!isAdmin || clearing) return;
    setClearing(true);
    try {
      await handleExportExcel();
      if (selectedFarmId) {
        await api.deleteAttendance({ date, farm_id: selectedFarmId });
      } else {
        await api.deleteAttendance({ date });
      }
      setAttendanceMap({});
      autosave.current?.stop();
      autosave.current = null;
      setRetry((value) => value + 1);
      setConflict(false);
      setDirty(false);
      setIsClearModalOpen(false);
      showToast('Attendance backup downloaded and records cleared from database for this day');
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Failed to clear attendance from database', true);
    } finally { setClearing(false); }
  };

  return (
    <div className="space-y-6">
      {/* 1. Header Row (Responsive for all devices) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2">
        <div>
          <h1 className="text-2xl sm:text-3xl lg:text-[2.8rem] font-extrabold text-[#242817] tracking-[-0.04em] leading-tight mb-1 sm:mb-1.5">
            Attendance
          </h1>
          <p className="text-sm sm:text-[1.1rem] text-[#6B7057] font-medium">
            Track work hours for personnel.
          </p>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap">
          <button
            onClick={() => void handleExportExcel().catch((error) => showToast(error.message, true))}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#FFFDF2] border-2 border-[#D9D9B8] text-[#242817] font-bold text-sm sm:text-base shadow-xs hover:bg-[#EFEFD8] transition-all cursor-pointer active:scale-95"
          >
            Export Attendance (Excel)
          </button>
          {isAdmin && <button
            disabled={!selectedFarmId || loading || loadError || dirty || clearing || saving}
            onClick={() => setIsClearModalOpen(true)}
            className="px-5 py-2.5 sm:px-8 sm:py-3.5 rounded-full bg-[#B91C1C] hover:bg-[#991B1B] text-white font-bold text-sm sm:text-base border-2 border-[#7F1D1D] shadow-xs transition-all cursor-pointer active:scale-95"
          >
            Save Excel &amp; Delete Attendance
          </button>}
        </div>
      </div>

      {!canRecord && <p className="rounded-xl border border-[var(--border)] p-4">Your account has read-only attendance access.</p>}
      {setupError && <p role="alert" className="rounded-xl border border-red-300 p-4 text-red-800">Farms and workers could not be loaded. <button type="button" onClick={() => setSetupRetry((value) => value + 1)} className="font-bold underline">Retry loading farms and workers</button></p>}
      {!setupLoading && !setupError && farms.length === 0 && <p role="status" className="rounded-xl border border-[var(--border)] p-4">No farms are available to your account. Ask your administrator to check your farm assignments.</p>}
      {saveError && !conflict && <div role="alert" className="rounded-xl border border-red-300 p-4 text-red-800"><p>{saveError} Your changes remain visible and are not yet confirmed as saved.</p><button type="button" onClick={() => autosave.current?.retry()} className="mt-2 font-bold underline">Retry saving</button><button type="button" onClick={() => { if (window.confirm('Reload saved attendance and discard unsaved choices?')) setRetry((value) => value + 1); }} className="ml-4 font-bold underline">Reload saved attendance</button></div>}
      {conflict && <div role="alert" className="rounded-xl border border-amber-400 bg-amber-50 p-4 text-amber-900 space-y-2"><p>Someone changed this attendance after you opened it. Your unsaved choices are still visible. Reload the latest records before making your changes again.</p><button type="button" onClick={() => { if (window.confirm('Reload the latest attendance and discard your unsaved choices?')) setRetry((value) => value + 1); }} className="rounded-full border border-amber-600 px-4 py-2 font-bold">Reload latest attendance</button></div>}
      {/* 2. Date & Farm Select Controls Card (Matching Screenshot fa8a4e8a.png) */}
      <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl p-5 shadow-xs grid grid-cols-1 md:grid-cols-2 gap-5">
        <div>
          <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-2">
            Date
          </label>
          <div className="relative">
            <DateInput
              aria-label="Attendance date"
              value={date}
              disabled={saving || clearing}
              onChange={(e) => { if (!dirty || window.confirm('Discard unsaved attendance changes?')) setDate(e.target.value); }}
              className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817] outline-none focus:border-[#596B2F]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-[#6B7057] uppercase tracking-wider mb-2">
            Farm
          </label>
          <select
            value={selectedFarmId}
            disabled={saving || clearing || setupLoading || setupError}
            onChange={(e) => { if (!dirty || window.confirm('Discard unsaved attendance changes?')) setSelectedFarmId(e.target.value); }}
            className="w-full px-4 py-3 bg-[#FFFDF2] border border-[#D9D9B8] rounded-xl text-sm font-semibold text-[#242817] outline-none focus:border-[#596B2F]"
          >
            <option value="" disabled>
              {setupLoading ? 'Loading farms...' : 'Select a farm...'}
            </option>
            {farms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} {f.location ? `(${f.location})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 3. Empty State or Workers Attendance List (Matching Screenshot fa8a4e8a.png) */}
      {!selectedFarmId ? (
        <div className="border border-dashed border-[#D9D9B8] rounded-2xl p-16 text-center text-[#555] bg-transparent">
          <p className="text-base font-medium">
            Please select a date and a farm to track attendance.
          </p>
        </div>
      ) : loading ? (
        <div className="flex justify-center py-16">
          <div className="w-10 h-10 border-4 border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin" />
        </div>
      ) : loadError ? (
        <div role="alert" className="p-5 rounded-xl border border-red-300 text-red-800">Attendance could not be loaded. <button className="underline" onClick={() => setRetry((value) => value + 1)}>Try again</button></div>
      ) : activeWorkers.length === 0 ? (
        <div className="border border-dashed border-[#D9D9B8] rounded-2xl p-16 text-center text-[#6B7057] bg-transparent">
          <p className="text-base font-medium">No active workers registered in the estate yet.</p>
        </div>
      ) : (
        <div className="space-y-5">
          <p role="status" aria-live="polite" className="min-h-6 text-sm font-semibold text-[#6B7057]">
            {saveError ? 'Changes not saved' : saving || dirty ? 'Saving attendance...' : 'Attendance saves automatically'}
          </p>

          {/* Workers Table Card */}
          <div className="bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl overflow-hidden shadow-xs min-w-0">
            <div className="overflow-x-auto overscroll-x-contain">
              <table className="w-full min-w-[300px] text-left text-sm">
                <thead className="bg-[#EFEFD8] border-b border-[#D9D9B8] text-[#555] uppercase text-xs font-bold tracking-wider">
                  <tr>
                    <th className="py-3.5 px-5">Worker Name</th>
                    <th className="py-3.5 px-5 text-center">Attendance / Hours</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D9D9B8]">
                  {activeWorkers.map((worker) => {
                    const status = attendanceMap[worker.id] ?? '';
                    const rate = rateAt(worker, date);
                    const hourly = rate.employment_type === 'hourly';
                    return (
                      <tr key={worker.id} className="hover:bg-[#F9F7E8] transition-colors">
                        <td className="py-4 px-5 font-bold text-[#242817]">{worker.name}</td>
                        <td className="py-4 px-5">
                          <>{hourly ? <label className="flex items-center gap-2"><input type="number" min="0" max="24" step="0.01" disabled={clearing || conflict || !canRecord} aria-label={`Hours for ${worker.name}`} value={status.startsWith('H:') ? status.slice(2) : status ? hoursFromStatus(status) : ''} onChange={(e) => setStatus(worker.id, `H:${e.target.value || 0}`)} className="w-28 rounded-xl border border-[#D9D9B8] bg-[#FFFDF2] px-3 py-2" /><span>hours</span></label> : <select disabled={clearing || conflict || !canRecord} aria-label={`Attendance for ${worker.name}`} value={status} onChange={(e) => setStatus(worker.id, e.target.value)} className="w-full min-w-36 rounded-xl border border-[#D9D9B8] bg-[#FFFDF2] px-3 py-2 text-sm font-semibold text-[#242817]">
                            <option value="" disabled>Not recorded</option><option value="0">Absent (0)</option><option value="1">Full Day (1)</option><option value="0.5">Half Day (0.5)</option><option value="OT">Overtime (OT)</option>
                          </select>}</>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Delete / Clear Modal */}
      <Modal
        isOpen={isAdmin && isClearModalOpen}
        onClose={() => { if (!clearing) setIsClearModalOpen(false); }}
        title="Are you sure?"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#3E452B] leading-relaxed">
            Download an Excel backup, then delete attendance for{' '}
            <strong className="text-[#242817]">{formatDateDDMMYYYY(date)}</strong> at{' '}
            <strong className="text-[#242817]">{farms.find((farm) => farm.id === selectedFarmId)?.name}</strong> from the database?
          </p>
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
            This deletes the saved records for this day and farm. Other days and farms stay unchanged.
          </div>
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#D9D9B8]">
            <button
              type="button"
              disabled={clearing}
              onClick={() => setIsClearModalOpen(false)}
              className="px-5 py-2.5 rounded-full bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] font-bold text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={handleConfirmSaveAndDelete}
              className="px-6 py-2.5 rounded-full bg-[#B91C1C] hover:bg-[#991B1B] text-white font-bold text-sm shadow-xs"
            >
              {clearing ? 'Working…' : 'Yes, download & delete'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
