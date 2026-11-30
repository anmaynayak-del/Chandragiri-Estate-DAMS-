'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';

export default function CloudBanner() {
  const [dismissed, setDismissed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [offline, setOffline] = useState(false);
  const [serverOffline, setServerOffline] = useState(false);

  useEffect(() => {
    setMounted(true);
    const update = () => {
      setOffline(!navigator.onLine);
      setDismissed(false);
    };
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const failed = () => { setServerOffline(true); setDismissed(false); };
    const recovered = () => setServerOffline(false);
    window.addEventListener('chandragiri:api-offline', failed);
    window.addEventListener('chandragiri:api-online', recovered);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.removeEventListener('chandragiri:api-offline', failed);
      window.removeEventListener('chandragiri:api-online', recovered);
    };
  }, []);

  if (dismissed || !mounted || (!offline && !serverOffline)) return null;

  return createPortal(
    <aside
      role="status"
      aria-live="polite"
      className="fixed bottom-3 left-3 right-3 sm:left-auto sm:right-6 sm:bottom-6 z-40 sm:max-w-md bg-[#EF4444] text-white px-4 py-3 rounded-xl shadow-lg flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold select-none animate-slide-up"
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 text-white" />
        <span>{offline ? 'You are offline. Reconnect to load or save estate records.' : 'Estate data is unavailable. Check your connection and retry.'}</span>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="text-white/80 hover:text-white shrink-0 p-1 rounded-md transition-colors"
        title="Dismiss notice"
        aria-label="Dismiss notice"
      >
        <X className="w-4 h-4" />
      </button>
    </aside>,
    document.body
  );
}
