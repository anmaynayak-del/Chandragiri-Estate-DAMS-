'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../lib/api';
import { localDateString } from '../lib/dates';
import { downloadEstateReport } from '../lib/lazyExports';
import { Farm } from '../types';

type Mode = 'date' | 'farm' | 'all';
type Step = 'choose' | 'dates' | 'farms' | 'review';
const primary = 'inline-flex items-center justify-center gap-2 rounded-full bg-[var(--primary)] px-5 py-3 text-sm font-bold text-white disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-full border border-[var(--border)] px-5 py-3 text-sm font-bold disabled:opacity-50';
const input = 'mt-2 block w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-[var(--text-strong)]';
const dateLabel = (date: string) => date ? new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

export default function ExportDataWizard() {
  const { isAdmin } = useAuth();
  const { showToast } = useToast();
  const [mode, setMode] = useState<Mode>('date');
  const [step, setStep] = useState<Step>('choose');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [dateScope, setDateScope] = useState<'range' | 'all'>('range');
  const [farmScope, setFarmScope] = useState<'all' | 'selected'>('all');
  const [farms, setFarms] = useState<Farm[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [farmError, setFarmError] = useState(false);
  const [audit, setAudit] = useState(false);
  const [allChats, setAllChats] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadFarms = useCallback(async () => {
    setLoading(true); setFarmError(false);
    try { const result = await api.getFarms(true); setFarms(result.farms); }
    catch { setFarmError(true); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    const today = localDateString();
    setStart(today.slice(0, 7) + '-01'); setEnd(today);
    void loadFarms();
  }, [loadFarms]);

  const choose = (choice: Mode) => {
    setMode(choice); setSelected([]); setAudit(isAdmin && choice === 'all'); setAllChats(isAdmin && choice === 'all');
    setDateScope(choice === 'date' ? 'range' : 'all');
    setFarmScope(choice === 'farm' ? 'selected' : 'all');
    setStep(choice === 'date' ? 'dates' : choice === 'farm' ? 'farms' : 'review');
  };
  const validDates = dateScope === 'all' || Boolean(start && end && start <= end);
  const validFarms = farmScope === 'all' || (!loading && !farmError && selected.length > 0);
  const next = () => {
    if (step === 'dates' && validDates) setStep(mode === 'date' ? 'farms' : 'review');
    if (step === 'farms' && validFarms) setStep(mode === 'farm' ? 'dates' : 'review');
  };
  const back = () => {
    if (step === 'review') setStep(mode === 'all' ? 'choose' : mode === 'date' ? 'farms' : 'dates');
    else if (step === 'dates') setStep(mode === 'farm' ? 'farms' : 'choose');
    else if (step === 'farms') setStep(mode === 'date' ? 'dates' : 'choose');
  };
  const run = async () => {
    if (!validDates || !validFarms) return;
    setBusy(true);
    try {
      await downloadEstateReport({
        ...(dateScope === 'range' ? { start, end } : {}),
        ...(farmScope === 'selected' ? { farms: selected } : {}),
        audit: isAdmin && audit,
        allChats: isAdmin && allChats,
        masters: isAdmin && mode === 'all',
      });
      showToast('Excel export downloaded');
    } catch (error) { showToast(error instanceof Error ? error.message : 'Export failed', true); }
    finally { setBusy(false); }
  };
  const position = step === 'choose' ? 1 : step === 'review' ? mode === 'all' ? 2 : 4 : (mode === 'date' ? step === 'dates' : step === 'farms') ? 2 : 3;

  return <section className="space-y-5 text-[var(--text-strong)]" aria-label="Export data options">
    <div aria-live="polite" aria-atomic="true">
      <p className="sr-only">Step {position} of {mode === 'all' && step !== 'choose' ? 2 : 4}</p>
      <h2 className="text-xl font-extrabold">{step === 'choose' ? 'How would you like to export?' : step === 'dates' ? 'Choose your dates' : step === 'farms' ? 'Which farms would you like?' : 'Review your export'}</h2>
    </div>

    {step === 'choose' && <div className="grid gap-3">
      {([
        { value: 'date', title: 'By Date Range' },
        { value: 'farm', title: 'By Farm' },
        { value: 'all', title: 'All Data' },
      ] as const).map(({ value, title }) => <button key={value} type="button" onClick={() => choose(value)} className="min-h-14 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-center text-base font-bold transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]">
        {title}
      </button>)}
    </div>}

    {step === 'dates' && <div className="space-y-4">
      {mode === 'farm' && <fieldset className="space-y-3"><legend className="sr-only">Date selection</legend>
        <label className="flex items-center gap-3"><input type="radio" name="export-date-scope" checked={dateScope === 'all'} onChange={() => setDateScope('all')} />All dates</label>
        <label className="flex items-center gap-3"><input type="radio" name="export-date-scope" checked={dateScope === 'range'} onChange={() => setDateScope('range')} />Specific date range</label>
      </fieldset>}
      {dateScope === 'range' && <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-semibold">Start date<input aria-label="Export start date" type="date" className={input} value={start} onChange={(event) => setStart(event.target.value)} /></label>
        <label className="text-sm font-semibold">End date<input aria-label="Export end date" type="date" className={input} value={end} onChange={(event) => setEnd(event.target.value)} /></label>
      </div>}
      {dateScope === 'range' && start && end && start > end && <p role="alert" className="text-sm text-red-700">End date must be on or after start date.</p>}
    </div>}

    {step === 'farms' && <div className="space-y-4">
      {mode === 'date' && <p className="text-sm text-[var(--text-muted)]">For {dateLabel(start)} – {dateLabel(end)}</p>}
      <fieldset className="space-y-3"><legend className="sr-only">Farm selection</legend>
        <label className="flex items-center gap-3"><input type="radio" name="export-farm-scope" checked={farmScope === 'all'} onChange={() => setFarmScope('all')} />All farms</label>
        <label className="flex items-center gap-3"><input type="radio" name="export-farm-scope" checked={farmScope === 'selected'} onChange={() => setFarmScope('selected')} />Specific farms</label>
      </fieldset>
      {farmScope === 'selected' && <fieldset className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"><legend className="px-1 text-sm font-semibold">Select one or more farms</legend>
        {loading ? <p role="status" className="text-sm">Loading farms…</p> : farmError ? <p role="alert" className="text-sm">Farms could not be loaded. <button type="button" className="underline" onClick={() => void loadFarms()}>Try again</button></p> : farms.length === 0 ? <p className="text-sm">No farms are available.</p> : farms.map((farm) => <label key={farm.id} className="flex items-center gap-3"><input type="checkbox" checked={selected.includes(farm.id)} onChange={(event) => setSelected((ids) => event.target.checked ? [...ids, farm.id] : ids.filter((id) => id !== farm.id))} />{farm.name}</label>)}
      </fieldset>}
    </div>}

    {step === 'review' && <div className="space-y-4">
      <dl className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div><dt className="text-xs font-bold uppercase text-[var(--text-muted)]">Dates</dt><dd className="mt-1 font-semibold">{dateScope === 'all' ? 'All dates' : `${dateLabel(start)} – ${dateLabel(end)}`}</dd></div>
        <div><dt className="text-xs font-bold uppercase text-[var(--text-muted)]">Farms</dt><dd className="mt-1 font-semibold">{farmScope === 'all' ? 'All farms' : farms.filter((farm) => selected.includes(farm.id)).map((farm) => farm.name).join(', ')}</dd></div>
      </dl>
      {isAdmin && <label className="flex items-center gap-3 text-sm"><input type="checkbox" disabled={busy} checked={audit} onChange={(event) => setAudit(event.target.checked)} />Include audit logs</label>}
      {isAdmin && <label className="flex items-center gap-3 text-sm"><input type="checkbox" disabled={busy} checked={allChats} onChange={(event) => setAllChats(event.target.checked)} />Include all users’ chat history</label>}
      <p className="text-xs text-[var(--text-muted)]">{!isAdmin ? 'Chat history is available only in administrator exports.' : allChats ? "Includes every user's chats for these dates, including archived chats." : 'Includes your own chats for these dates, including archived chats.'}</p>
      {isAdmin && mode === 'all' && <p className="text-xs text-[var(--text-muted)]">Includes complete worker and farm lists, balances, attendance and payment records, and worker change history, including archived workers and farms.</p>}
    </div>}

    {step !== 'choose' && <div className="flex flex-wrap justify-between gap-3 border-t border-[var(--border)] pt-4">
      <button type="button" disabled={busy} className={secondary} onClick={back}>Back</button>
      {step === 'review' ? <button type="button" disabled={busy || !validDates || !validFarms} className={primary} onClick={() => void run()}>{busy ? 'Exporting…' : 'Download Excel'}</button> : <button type="button" disabled={step === 'dates' ? !validDates : !validFarms} className={primary} onClick={next}>Continue</button>}
    </div>}
  </section>;
}
