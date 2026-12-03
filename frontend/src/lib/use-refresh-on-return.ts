'use client';
import { useEffect, useRef } from 'react';

/**
 * Re-reads server data when the user comes back to an open page (tab focus or visibility)
 * and, optionally, on a light interval while the page is visible. Never reloads the page.
 */
export function useRefreshOnReturn(refresh: () => void, intervalMs = 0) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);
  useEffect(() => {
    let last = Date.now();
    const run = () => {
      // Coalesce focus + visibilitychange firing together.
      if (document.visibilityState !== 'visible' || Date.now() - last < 2000) return;
      last = Date.now();
      latest.current();
    };
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', run);
    const timer = intervalMs > 0 ? window.setInterval(run, intervalMs) : undefined;
    return () => {
      window.removeEventListener('focus', run);
      document.removeEventListener('visibilitychange', run);
      if (timer) window.clearInterval(timer);
    };
  }, [intervalMs]);
}
