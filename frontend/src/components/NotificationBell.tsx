'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import Modal from './Modal';
import { api } from '../lib/api';
import { formatDateTimeDDMMYYYY } from '../lib/dates';
import type { InboxNotification } from '../types';
import PageLink from './PageLink';
import { useAuth } from '../context/AuthContext';

export default function NotificationBell() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<InboxNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fetching = useRef(false);
  const mounted = useRef(true);
  const userId = user?.id;

  const load = useCallback(async (before?: string) => {
    if (!userId || fetching.current) return;
    fetching.current = true; setLoading(true); setError('');
    try {
      const result = await api.getNotificationInbox(before);
      if (!mounted.current) return;
      setItems(previous => before ? [...previous, ...result.notifications.filter(item => !previous.some(old => old.id === item.id))] : result.notifications);
      setUnread(result.unread); setCursor(result.next_cursor);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Notifications could not be loaded');
    } finally {
      fetching.current = false;
      if (mounted.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  useEffect(() => {
    let last = Date.now();
    const refresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 15_000) return;
      last = Date.now(); void load();
    };
    const pushed = (event: MessageEvent) => { if (event.data?.type === 'ESTATE_NOTIFICATION') void load(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    navigator.serviceWorker?.addEventListener('message', pushed);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      navigator.serviceWorker?.removeEventListener('message', pushed);
    };
  }, [load]);

  const markRead = async (ids: string[]) => {
    if (!ids.length || busy) return;
    setBusy(true); setError('');
    try {
      for (let start = 0; start < ids.length; start += 100) await api.markNotificationsRead(ids.slice(start, start + 100));
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Notifications could not be updated');
    } finally { setBusy(false); }
  };

  return <>
    <button type="button" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} onClick={() => { setOpen(true); void load(); }}
      className="fixed top-4 right-4 sm:top-6 sm:right-6 z-40 rounded-lg border border-[#D9D9B8] bg-[#FFFDF2] w-11 h-11 flex items-center justify-center text-[#242817] shadow-xs">
      <Bell className="w-5 h-5" />
      {unread > 0 && <span className="absolute -right-2 -top-2 min-w-5 rounded-full bg-red-700 px-1 text-xs font-bold text-white">{unread > 99 ? '99+' : unread}</span>}
    </button>
    <Modal isOpen={open} onClose={() => setOpen(false)} title="Notifications" maxWidth="max-w-xl">
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3"><p className="text-sm font-semibold">{unread} unread</p><button type="button" disabled={loading || busy || !items.some(item => !item.read_at)} onClick={() => void markRead(items.filter(item => !item.read_at).map(item => item.id))} className="text-sm font-bold underline disabled:opacity-50">Mark displayed as read</button></div>
        {error && <div role="alert" className="rounded-xl border border-red-300 p-3 text-sm text-red-800">{error}<button type="button" onClick={() => void load()} className="ml-2 underline">Retry</button></div>}
        {loading && <p role="status" className="text-sm">Loading notifications…</p>}
        {!loading && !error && !items.length && <p className="py-8 text-center text-sm text-[#6B7057]">No notifications yet.</p>}
        <ul className="space-y-3">{items.map(item => <li key={item.id} className={`rounded-xl border border-[#D9D9B8] p-4 ${item.read_at ? '' : 'bg-[#EFEFD8]'}`}>
          <p className="font-bold text-[#242817]">{item.title}</p>
          <p className="mt-1 break-words text-sm text-[#3E452B]">{item.message}</p>
          <p className="mt-2 text-xs text-[#6B7057]">{formatDateTimeDDMMYYYY(item.created_at)}</p>
          <div className="mt-3 flex items-center justify-between gap-3">
            <PageLink href={item.url} onClick={() => setOpen(false)} className="text-sm font-bold underline">View details</PageLink>
            {!item.read_at && <button type="button" disabled={busy || loading} onClick={() => void markRead([item.id])} className="text-sm font-semibold underline disabled:opacity-50">Mark as read</button>}
          </div>
        </li>)}</ul>
        {cursor && <button type="button" disabled={loading || busy} onClick={() => void load(cursor)} className="w-full rounded-full border border-[#596B2F] px-4 py-2 font-bold disabled:opacity-50">Load older notifications</button>}
      </div>
    </Modal>
  </>;
}
