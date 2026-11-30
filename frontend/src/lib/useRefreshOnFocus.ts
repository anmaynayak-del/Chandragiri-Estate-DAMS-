'use client';

import { useEffect } from 'react';

// Tabs show the latest server data when a user returns from another tab.
export function useRefreshOnFocus(refresh: () => void, intervalMs = 0, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    const update = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 1500) return;
      last = Date.now();
      refresh();
    };
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    const timer = intervalMs > 0 ? window.setInterval(update, intervalMs) : undefined;
    return () => {
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [refresh, intervalMs, enabled]);
}
