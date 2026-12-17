'use client';

import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import Modal from './Modal';
import DateInput from './DateInput';
import { api } from '../lib/api';
import { formatDateDDMMYYYY, localDateString } from '../lib/dates';
import { attendanceStatusLabel, rateAt } from '../lib/wages';
import type { AiAttendancePreview, Farm, Worker } from '../types';

type Props = { isOpen: boolean; onClose: () => void; onSaved: (preview: AiAttendancePreview, reply: string) => void; getConversationId?: () => string };
const field = 'w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text-strong)] disabled:opacity-50';
const primary = 'rounded-full bg-[var(--text-strong)] px-5 py-2.5 text-sm font-semibold text-[var(--surface)] disabled:opacity-40';

export default function AiAttendanceEditor({ isOpen, onClose, onSaved, getConversationId }: Props) {
  const [farms, setFarms] = useState<Farm[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [farmId, setFarmId] = useState('');
  const [date, setDate] = useState('');
  const [search, setSearch] = useState('');
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [versions, setVersions] = useState<Record<string, string | null>>({});
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [setupLoading, setSetupLoading] = useState(false);
  const [recordLoading, setRecordLoading] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [recordError, setRecordError] = useState('');
  const [error, setError] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [setupRetry, setSetupRetry] = useState(0);
  const [recordRetry, setRecordRetry] = useState(0);
  const [preview, setPreview] = useState<{ token: string; data: AiAttendancePreview } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const confirmationId = useRef('');
  const activeWorkers = workers.filter((worker) => worker.is_active !== false && !worker.archived_at);
  const changes = Object.fromEntries(Object.entries(selections).filter(([id, status]) => status && status !== saved[id] && activeWorkers.some((worker) => worker.id === id)));
  const changeCount = Object.keys(changes).length;

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setFarmId(''); setDate(localDateString()); setSearch(''); setPreview(null); setSelections({}); setError(''); setNeedsReload(false);
    setSetupLoading(true); setSetupError(''); setFarms([]); setWorkers([]);
    void api.getAttendanceSetup().then((result) => {
      if (!cancelled) { setFarms(result.farms); setWorkers(result.workers); }
    }).catch((cause) => { if (!cancelled) setSetupError(cause instanceof Error ? cause.message : 'Farms and workers could not be loaded.'); })
      .finally(() => { if (!cancelled) setSetupLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, setupRetry]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setSaved({}); setVersions({}); setSelections({}); setPreview(null); setRecordError(''); setError(''); setNeedsReload(false);
    if (!farmId || !date) { setRecordLoading(false); return; }
    setRecordLoading(true);
    void api.getAttendance({ date, farm_id: farmId }).then((result) => {
      if (!cancelled) { setSaved(result.attendance?.[date]?.[farmId] || {}); setVersions(result.versions || {}); }
    }).catch((cause) => { if (!cancelled) setRecordError(cause instanceof Error ? cause.message : 'Attendance could not be loaded.'); })
      .finally(() => { if (!cancelled) setRecordLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, date, farmId, recordRetry]);

  useEffect(() => {
    if (!isOpen || !changeCount) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isOpen, changeCount]);

  const close = () => {
    if (busy.current) return;
    if ((changeCount || preview) && !window.confirm('Close attendance? Your unsaved selections will be discarded.')) return;
    onClose();
  };
  const reload = () => {
    if (busy.current || ((changeCount || preview) && !window.confirm('Reload attendance? Your unsaved selections will be replaced by the latest records.'))) return;
    setRecordRetry((value) => value + 1);
  };
  const changeContext = (value: string, target: 'date' | 'farm') => {
    if (busy.current || (changeCount && !window.confirm('Change the date or farm? Your current attendance selections will be discarded.'))) return;
    if (target === 'date') setDate(value); else setFarmId(value);
  };
  const failed = (cause: unknown) => {
    setError(cause instanceof Error ? cause.message : 'Attendance could not be saved. Please try again.');
    const status = (cause as { status?: number })?.status;
    if (status === 409 || status === 428 || (cause instanceof Error && /preview has expired/i.test(cause.message))) setNeedsReload(true);
  };
  const review = async () => {
    if (busy.current || !farmId || !date || !changeCount || recordLoading || recordError || needsReload) return;
    busy.current = true; setReviewing(true); setError('');
    try {
      const response = await api.previewAiAttendance({ date, farm_id: farmId, records: changes, expected: Object.fromEntries(Object.keys(changes).map((id) => [id, versions[id] ?? null])), ...(getConversationId ? { conversationId: getConversationId(), requestId: crypto.randomUUID() } : {}) });
      if (!response.pendingToken || !response.attendancePreview) throw new Error('Attendance could not be reviewed. Reload and try again.');
      setPreview({ token: response.pendingToken, data: response.attendancePreview });
      if (getConversationId) confirmationId.current = crypto.randomUUID();
    } catch (cause) { failed(cause); }
    finally { busy.current = false; setReviewing(false); }
  };
  const save = async () => {
    if (busy.current || !preview || needsReload) return;
    busy.current = true; setSaving(true); setError('');
    try {
      const response = await api.chatWithAi({ prompt: 'yes', pendingToken: preview.token, ...(getConversationId ? { conversationId: getConversationId(), requestId: confirmationId.current } : {}) });
      if (!response.changed) throw new Error(response.reply || 'Attendance was not updated. Reload and try again.');
      onSaved(preview.data, response.reply);
      setSelections({}); setPreview(null); onClose();
    } catch (cause) { failed(cause); }
    finally { busy.current = false; setSaving(false); }
  };
  const filteredWorkers = activeWorkers.filter((worker) => `${worker.name} ${worker.role}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));

  return <Modal isOpen={isOpen} onClose={close} title={preview ? 'Review attendance' : 'Record or edit attendance'} maxWidth="max-w-2xl">
    <div className="space-y-4 text-[var(--text-body)]">
      {error && <div role="alert" className="rounded-xl border border-amber-300 bg-[var(--surface-hover)] p-3 text-sm"><p>{error}</p>{needsReload && <button type="button" disabled={saving || reviewing} onClick={reload} className="mt-2 font-semibold underline">Reload attendance</button>}</div>}
      {preview ? <>
        <div className="rounded-xl bg-[var(--surface-hover)] p-4"><p className="font-semibold">{preview.data.farmName}</p><p className="mt-1 text-sm">{formatDateDDMMYYYY(preview.data.date)} · {preview.data.entries.length} {preview.data.entries.length === 1 ? 'worker' : 'workers'}</p></div>
        <p className="text-sm text-[var(--text-muted)]">Review the previous and new attendance. Nothing is saved until you choose Yes.</p>
        <div className="overflow-x-auto rounded-xl border border-[var(--border)]"><table className="w-full text-left text-sm"><thead className="bg-[var(--surface-hover)]"><tr><th className="p-3">Worker</th><th className="p-3">Previous</th><th className="p-3">New attendance</th></tr></thead><tbody>{preview.data.entries.map((entry) => <tr key={entry.workerId} className="border-t border-[var(--border)]"><th className="p-3 font-medium">{entry.workerName}</th><td className="p-3 text-[var(--text-muted)]">{attendanceStatusLabel(entry.before)}</td><td className="p-3 font-semibold">{entry.after === null ? 'Remove record' : attendanceStatusLabel(entry.after)}</td></tr>)}</tbody></table></div>
        <p className="text-xs text-[var(--text-muted)]">Saved changes are labelled “Changes done in AI” in the audit history and exports.</p>
        <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] pt-4"><button type="button" disabled={saving} onClick={() => { setPreview(null); if (!needsReload) setError(''); }} className="rounded-full border border-[var(--border)] px-4 py-2.5 text-sm">Back to edit</button><button type="button" disabled={saving || needsReload} onClick={() => void save()} className={primary}>{saving ? 'Saving attendance...' : 'Yes, update attendance'}</button></div>
      </> : setupLoading ? <p role="status" className="flex items-center gap-2 py-6 text-sm"><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />Loading farms and workers...</p> : setupError ? <div role="alert" className="space-y-3 text-sm"><p>{setupError}</p><button type="button" onClick={() => setSetupRetry((value) => value + 1)} className="font-semibold underline">Retry loading farms</button></div> : <>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium">Attendance date<DateInput aria-label="AI attendance date" value={date} disabled={reviewing} onChange={(event) => changeContext(event.target.value, 'date')} wrapperClassName="mt-1.5" className={field} /></label><label className="text-sm font-medium">Farm<select aria-label="AI attendance farm" value={farmId} disabled={reviewing} onChange={(event) => changeContext(event.target.value, 'farm')} className={`${field} mt-1.5`}><option value="">Select a farm</option>{farms.map((farm) => <option key={farm.id} value={farm.id}>{farm.name}</option>)}</select></label></div>
        {!farms.length && <p className="text-sm text-[var(--text-muted)]">No farms are available for attendance. Ask an administrator to check your farm access.</p>}
        {farmId && date && (recordLoading ? <p role="status" className="py-4 text-sm">Loading current attendance...</p> : recordError ? <div role="alert" className="space-y-2 text-sm"><p>{recordError}</p><button type="button" onClick={reload} className="font-semibold underline">Retry loading attendance</button></div> : <>
          <p className="text-sm text-[var(--text-muted)]">Choose attendance for the workers you want to update. Everyone else stays unchanged.</p>
          <input aria-label="Search attendance workers" placeholder="Search workers" value={search} disabled={reviewing} onChange={(event) => setSearch(event.target.value)} className={field} />
          <div className="space-y-2">{filteredWorkers.map((worker) => {
            const hourly = rateAt(worker, date).employment_type === 'hourly';
            return <div key={worker.id} className="grid gap-2 rounded-xl border border-[var(--border)] p-3 sm:grid-cols-[1fr_200px] sm:items-center"><div className="min-w-0"><p className="break-words text-sm font-semibold">{worker.name}</p><p className="mt-0.5 text-xs text-[var(--text-muted)]">Current: {attendanceStatusLabel(saved[worker.id])}{hourly ? ' · Hourly worker' : ''}</p></div>{hourly ? <input type="number" min="0" max="24" step="0.01" inputMode="decimal" aria-label={`Hours for ${worker.name}`} placeholder="Hours (0–24), or leave unchanged" disabled={reviewing} value={selections[worker.id]?.slice(2) ?? ''} onChange={(event) => setSelections((previous) => ({ ...previous, [worker.id]: event.target.value === '' ? '' : `H:${event.target.value}` }))} className={field} /> : <select aria-label={`Attendance for ${worker.name}`} disabled={reviewing} value={selections[worker.id] ?? ''} onChange={(event) => setSelections((previous) => ({ ...previous, [worker.id]: event.target.value }))} className={field}><option value="">Leave unchanged</option><option value="1">Full day</option><option value="0.5">Half day</option><option value="OT">Full day + overtime</option><option value="0">Absent</option></select>}</div>;
          })}</div>
          {!filteredWorkers.length && <p className="py-3 text-sm text-[var(--text-muted)]">{search ? 'No workers match your search.' : 'No active workers are available.'}</p>}
        </>)}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4"><p className="text-xs text-[var(--text-muted)]">{changeCount} {changeCount === 1 ? 'change' : 'changes'} selected · Up to 100 per review</p><button type="button" disabled={!farmId || !date || !changeCount || changeCount > 100 || reviewing || recordLoading || Boolean(recordError) || needsReload} onClick={() => void review()} className={primary}>{reviewing ? 'Preparing overview...' : 'Review attendance'}</button></div>
      </>}
    </div>
  </Modal>;
}
