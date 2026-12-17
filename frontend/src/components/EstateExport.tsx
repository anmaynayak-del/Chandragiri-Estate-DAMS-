'use client';
import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, request } from '../lib/api';
import { downloadEstateReport } from '../lib/lazyExports';
import { localDateString } from '../lib/dates';
import DateInput from './DateInput';
import { Farm } from '../types';

export default function EstateExport({ cloud = false }: { cloud?: boolean }) {
  const { isAdmin } = useAuth();
  const { showToast } = useToast();
  const [start, setStart] = useState(''); const [end, setEnd] = useState('');
  const [farms, setFarms] = useState<Farm[]>([]); const [selected, setSelected] = useState<string[]>([]);
  const [audit, setAudit] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => { const date = localDateString(); setStart(date.slice(0, 7) + '-01'); setEnd(date); void api.getFarms(true).then((result) => setFarms(result.farms)).catch(() => {}); }, []);
  const run = async (sheets = false) => {
    setBusy(true);
    try {
      const filter = { start, end, farms: selected, audit: isAdmin && audit };
      if (sheets) await request('/backup/sync', { method: 'POST', body: JSON.stringify(filter) }); else await downloadEstateReport(filter);
      showToast(sheets ? 'Backup saved and Google Sheets updated' : 'Excel export downloaded');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Export failed', true); }
    finally { setBusy(false); }
  };
  return <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
    <h2 className="font-bold text-lg text-[var(--text-strong)]">Export attendance and wages</h2>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">Start date<DateInput aria-label="Export start date" value={start} onChange={(e) => setStart(e.target.value)} wrapperClassName="mt-1" className="block w-full rounded-lg border border-[var(--border)] p-2" /></label>
      <label className="text-sm">End date<DateInput aria-label="Export end date" value={end} onChange={(e) => setEnd(e.target.value)} wrapperClassName="mt-1" className="block w-full rounded-lg border border-[var(--border)] p-2" /></label>
    </div>
    <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="mb-2 font-semibold">Farms (leave unchecked for all farms)</legend>{farms.map((farm) => <label key={farm.id} className="flex items-center gap-2"><input type="checkbox" checked={selected.includes(farm.id)} onChange={(e) => setSelected((ids) => e.target.checked ? [...ids, farm.id] : ids.filter((id) => id !== farm.id))} />{farm.name}</label>)}</fieldset>
    {isAdmin && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={audit} onChange={(e) => setAudit(e.target.checked)} />Include audit logs for this date range</label>}
    <p className="text-xs text-[var(--text-muted)]">Excel follows the reference attendance calendar and monthly wage sheets. Payments are listed by worker; they are not allocated to individual farms.</p>
    <div className="flex gap-3 flex-wrap"><button disabled={busy || !start || !end || start > end} onClick={() => void run()} className="rounded-full bg-[var(--primary)] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Exporting…' : 'Download Excel'}</button>{cloud && isAdmin && <button disabled={busy || !start || !end || start > end} onClick={() => void run(true)} className="rounded-full border border-[var(--border)] px-5 py-2.5 text-sm font-bold disabled:opacity-50">Upload to Google Sheets</button>}</div>
  </section>;
}
