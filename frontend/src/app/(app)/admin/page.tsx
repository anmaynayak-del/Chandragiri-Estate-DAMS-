'use client';
import { useCallback, useEffect, useState } from 'react';
import { replacePage } from '../../../lib/navigation';
import { ShieldAlert, RefreshCw, UserPlus, Pencil, Trash2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { api, request, clearToken } from '../../../lib/api';
import { User, Farm, AuditLog, UserRole, AccountType } from '../../../types';
import Modal from '../../../components/Modal';
import DateInput from '../../../components/DateInput';
import EstateExport from '../../../components/EstateExport';
import { formatDateTimeDDMMYYYY } from '../../../lib/dates';

type BackupStatus = { url: string; serviceAccountEmail: string; lastSuccess: number | null; lastAuditSync: number | null; lastError: string | null; schedule: string };
const inputClass = 'w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--text-strong)]';
const buttonClass = 'rounded-full bg-[var(--primary)] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50';

export default function AdminPage() {
  const { isAdmin, user } = useAuth(); const { showToast } = useToast();
  const [tab, setTab] = useState<'users' | 'logs' | 'backup'>('users');
  const [users, setUsers] = useState<User[]>([]); const [farms, setFarms] = useState<Farm[]>([]); const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<User | null>(null); const [open, setOpen] = useState(false);
  const [username, setUsername] = useState(''); const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('user'); const [accountType, setAccountType] = useState<AccountType>('normal');
  const [duration, setDuration] = useState('5'); const [unit, setUnit] = useState('days');
  const [allFarms, setAllFarms] = useState(false); const [farmIds, setFarmIds] = useState<string[]>([]);
  const [addWorkers, setAddWorkers] = useState(false); const [addFarms, setAddFarms] = useState(false);
  const [action, setAction] = useState('all'); const [logUser, setLogUser] = useState('all'); const [logStart, setLogStart] = useState(''); const [logEnd, setLogEnd] = useState('');
  const [backup, setBackup] = useState<BackupStatus | null>(null); const [url, setUrl] = useState('');
  const fetchLogs = useCallback(async () => {
    const result = await api.getLogs({ limit: 100, action_type: action, username: logUser, start_date: logStart, end_date: logEnd }); setLogs(result.logs);
  }, [action, logUser, logStart, logEnd]);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [accounts, estate, status] = await Promise.all([api.getUsers(), api.getFarms(), request<BackupStatus>('/backup')]);
      setUsers(accounts.users); setFarms(estate.farms); setBackup(status); setUrl(status.url);
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not load admin data', true); }
    finally { setLoading(false); }
  }, [showToast]);
  useEffect(() => { if (isAdmin) void refresh(); }, [isAdmin, refresh]);
  useEffect(() => { if (isAdmin) void fetchLogs().catch((error) => showToast(error.message, true)); }, [isAdmin, fetchLogs, showToast]);
  const openAccount = (target: User | null) => {
    setEditing(target); setUsername(target?.username || ''); setPassword(''); setRole(target?.role || 'user'); setAccountType(target?.account_type || 'normal');
    setAddWorkers(target?.permissions?.add_workers === true); setAddFarms(target?.permissions?.add_farms === true);
    setAllFarms(target ? !Array.isArray(target.permissions?.farm_ids) : false); setFarmIds(target?.permissions?.farm_ids || []); setOpen(true);
  };
  const saveAccount = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      const permissions = { ...editing?.permissions, record_attendance: editing?.permissions?.record_attendance ?? true, add_workers: role === 'admin' || addWorkers, add_farms: role === 'admin' || addFarms, ...(allFarms ? {} : { farm_ids: farmIds }) };
      if (allFarms) delete permissions.farm_ids;
      if (editing) {
        const result = await api.updateUser(editing.id, { username, ...(password ? { password } : {}), permissions });
        if (result.signInAgain) { clearToken(); replacePage('/login/'); return; }
      } else await api.createUser({ username, password, role, account_type: accountType, duration_val: duration, duration_unit: unit, permissions });
      setOpen(false); setPassword(''); showToast(editing ? 'Account updated. Existing sessions must sign in again.' : 'User created'); await refresh();
    } catch (error) { showToast(error instanceof Error ? error.message : 'Could not save account', true); }
    finally { setBusy(false); }
  };
  const removeUser = async (target: User) => {
    if (!window.confirm(`Delete user '${target.username}'?`)) return;
    try { await api.deleteUser(target.id); await refresh(); showToast('User deleted'); } catch (error) { showToast((error as Error).message, true); }
  };
  const saveUrl = async () => {
    setBusy(true);
    try { const status = await request<BackupStatus>('/backup', { method: 'PUT', body: JSON.stringify({ url }) }); setBackup(status); setUrl(status.url); showToast('Google Sheets destination saved on the server'); }
    catch (error) { showToast((error as Error).message, true); } finally { setBusy(false); }
  };
  const sync = async () => {
    setBusy(true);
    try { await request('/backup/sync', { method: 'POST', body: '{}' }); await refresh(); showToast('Daily backup and audit archive saved in Google Sheets'); }
    catch (error) { showToast((error as Error).message, true); await refresh(); } finally { setBusy(false); }
  };
  if (!isAdmin) return <div className="p-8 text-center"><ShieldAlert className="mx-auto" /><h1>Administrator access required</h1></div>;
  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-extrabold text-[var(--text-strong)]">Admin Command Center</h1><p className="mt-2 text-[var(--text-muted)]">Manage users, farm access, audit history and daily backups.</p></div><div className="flex gap-3"><button aria-label="Refresh admin data" onClick={() => { void refresh(); void fetchLogs(); }} disabled={loading} className="rounded-full border border-[var(--border)] p-3"><RefreshCw className={loading ? 'animate-spin h-5 w-5' : 'h-5 w-5'} /></button><button onClick={() => openAccount(null)} className={buttonClass}><UserPlus className="mr-2 inline h-4 w-4" />Create User</button></div></div>
    <div className="flex flex-wrap gap-2">{(['users', 'logs', 'backup'] as const).map((item) => <button key={item} onClick={() => setTab(item)} className={tab === item ? buttonClass : 'rounded-full border border-[var(--border)] px-5 py-2.5 text-sm font-bold'}>{item === 'users' ? `Users (${users.length})` : item === 'logs' ? 'Audit Logs' : 'Backup & Google Sheets'}</button>)}</div>
    {tab === 'users' && <div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]"><table className="w-full min-w-[600px] text-left text-sm"><thead className="bg-[var(--surface-hover)]"><tr>{['Username', 'Role', 'Account', 'Attendance farms', 'Actions'].map((label) => <th key={label} className="p-4">{label}</th>)}</tr></thead><tbody>{users.map((account) => <tr key={account.id} className="border-t border-[var(--border)]"><td className="p-4 font-bold">{account.username}</td><td className="p-4 capitalize">{account.role}</td><td className="p-4">{account.isExpired ? 'Expired' : account.account_type}</td><td className="p-4">{account.role === 'admin' || !Array.isArray(account.permissions?.farm_ids) ? 'All farms' : account.permissions.farm_ids.map((id) => farms.find((farm) => farm.id === id)?.name || 'Removed farm').join(', ') || 'No farms assigned'}</td><td className="p-4 whitespace-nowrap"><button aria-label={`Edit ${account.username}`} onClick={() => openAccount(account)} className="p-2"><Pencil className="h-4 w-4" /></button><button aria-label={`Delete ${account.username}`} disabled={account.id === user?.id} onClick={() => void removeUser(account)} className="p-2 text-red-600 disabled:opacity-25"><Trash2 className="h-4 w-4" /></button></td></tr>)}</tbody></table></div>}
    {tab === 'logs' && <section className="space-y-4"><div className="grid gap-3 sm:grid-cols-4"><label className="text-sm">Action<select aria-label="Audit action filter" className={inputClass} value={action} onChange={(e) => setAction(e.target.value)}><option value="all">All actions</option>{[...new Set(logs.map((log) => log.action_type)), ...(action === 'all' ? [] : [action])].filter((value, index, list) => list.indexOf(value) === index).map((value) => <option key={value}>{value}</option>)}</select></label><label className="text-sm">User<select aria-label="Audit user filter" className={inputClass} value={logUser} onChange={(e) => setLogUser(e.target.value)}><option value="all">All users</option>{users.map((account) => <option key={account.id}>{account.username}</option>)}</select></label><label className="text-sm">From<DateInput aria-label="Audit start date" className={inputClass} value={logStart} onChange={(e) => setLogStart(e.target.value)} /></label><label className="text-sm">To<DateInput aria-label="Audit end date" className={inputClass} value={logEnd} onChange={(e) => setLogEnd(e.target.value)} /></label></div><p className="text-sm text-[var(--text-muted)]">Latest 100 matching events. The complete history stays in the database and is archived to Google Sheets.</p><div className="overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr>{['User', 'Action', 'Description and AI chat', 'Time'].map((label) => <th className="p-4" key={label}>{label}</th>)}</tr></thead><tbody>{logs.map((log) => <tr key={log.id} className="border-t border-[var(--border)]"><td className="p-4 font-semibold">{log.username}</td><td className="p-4">{log.action_type}</td><td className="p-4 max-w-lg"><p>{log.action_description}</p>{log.details != null && <details className="mt-2"><summary className="cursor-pointer text-[var(--primary)]">View details</summary><pre className="whitespace-pre-wrap break-words text-xs mt-2">{JSON.stringify(log.details, null, 2)}</pre></details>}</td><td className="p-4 whitespace-nowrap">{formatDateTimeDDMMYYYY(log.created_at)}</td></tr>)}</tbody></table></div></section>}
    {tab === 'backup' && <section className="space-y-5"><div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"><h2 className="text-lg font-bold">Google Sheets daily backup</h2><p className="text-sm">{backup?.schedule || 'Loading backup status…'}</p><label className="block text-sm">Spreadsheet URL<input aria-label="Google Sheets URL" type="url" className={inputClass} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…/edit" /></label><div className="flex flex-wrap gap-3"><button className={buttonClass} disabled={busy} onClick={() => void saveUrl()}>Save URL</button><button className={buttonClass} disabled={busy || !backup?.url} onClick={() => void sync()}>{busy ? 'Working…' : 'Back up now'}</button>{backup?.url && <a className="p-2 text-sm underline" href={backup.url} target="_blank" rel="noreferrer">Open Google Sheet</a>}</div>{backup?.serviceAccountEmail && <p className="break-all text-sm">Give this service account Editor access to the spreadsheet: <strong>{backup.serviceAccountEmail}</strong></p>}<p className="text-sm">Last daily backup: {backup?.lastSuccess ? formatDateTimeDDMMYYYY(backup.lastSuccess) : 'No successful backup yet'}. Last audit archive: {backup?.lastAuditSync ? formatDateTimeDDMMYYYY(backup.lastAuditSync) : 'Not yet synced'}.</p>{backup?.lastError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{backup.lastError}</p>}</div><EstateExport cloud /></section>}
    <Modal isOpen={open} onClose={() => { setOpen(false); setPassword(''); }} title={editing ? `Edit ${editing.username}` : 'Create New User Account'}><form onSubmit={saveAccount} className="space-y-4"><label className="block text-sm">Username<input aria-label="Account username" className={inputClass} value={username} onChange={(e) => setUsername(e.target.value)} required maxLength={64} autoComplete="off" /></label><label className="block text-sm">{editing ? 'New password (leave empty to keep current)' : 'Password'}<input aria-label="Account password" className={inputClass} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required={!editing} minLength={12} maxLength={128} autoComplete="new-password" placeholder={editing ? 'Leave empty to keep current password' : 'Enter password'} /></label>{!editing && <div className="grid grid-cols-2 gap-3"><label className="text-sm">Role<select aria-label="Account role" className={inputClass} value={role} onChange={(e) => setRole(e.target.value as UserRole)}><option value="user">User</option><option value="admin">Admin</option></select></label><label className="text-sm">Account type<select className={inputClass} value={accountType} onChange={(e) => setAccountType(e.target.value as AccountType)}><option value="normal">Permanent</option><option value="time_bound">Temporary</option><option value="demo">Demo</option></select></label></div>}{!editing && accountType === 'time_bound' && <div className="flex gap-3"><input aria-label="Access duration" type="number" min="1" className={inputClass} value={duration} onChange={(e) => setDuration(e.target.value)} /><select aria-label="Duration unit" className={inputClass} value={unit} onChange={(e) => setUnit(e.target.value)}><option value="hours">Hours</option><option value="days">Days</option><option value="months">Months</option></select></div>}{role !== 'admin' && <fieldset className="space-y-3 rounded-xl border border-[var(--border)] p-4"><legend className="text-sm font-bold">User permissions</legend><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={addWorkers} onChange={(e) => setAddWorkers(e.target.checked)} />Allow adding workers</label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={addFarms} onChange={(e) => setAddFarms(e.target.checked)} />Allow adding farms</label></fieldset>}{role !== 'admin' && <fieldset className="space-y-3 rounded-xl border border-[var(--border)] p-4"><legend className="text-sm font-bold">Attendance farm access</legend><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allFarms} onChange={(e) => setAllFarms(e.target.checked)} />All farms, including future farms</label>{!allFarms && farms.map((farm) => <label className="flex items-center gap-2 text-sm" key={farm.id}><input type="checkbox" checked={farmIds.includes(farm.id)} onChange={(e) => setFarmIds((ids) => e.target.checked ? [...ids, farm.id] : ids.filter((id) => id !== farm.id))} />{farm.name}</label>)}</fieldset>}<div className="flex justify-end gap-3"><button type="button" className="px-4 text-sm" onClick={() => { setOpen(false); setPassword(''); }}>Cancel</button><button className={buttonClass} type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save account' : 'Create account'}</button></div></form></Modal>
  </div>;
}
