import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { flushAll } from './pendingSaves';

const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * Shows a non-blocking prompt when a new app version (a new Cloudflare Pages deployment) is
 * waiting. Nothing reloads on its own: the new version activates only when the user taps
 * „Aktualisieren“, after pending editor saves are flushed. „Später“ keeps the current version
 * until the next start. Service-worker updates never touch IndexedDB, so local data and the
 * unsynchronised change queue survive every update.
 *
 * An installed app can stay open for days, so besides the browser's own check on navigation
 * the service worker is asked for updates every hour and whenever the app returns to the
 * foreground; `sw.js` is served with `no-cache` (public/_headers).
 */
export function UpdateBanner() {
  const [update, setUpdate] = useState<null | ((reload?: boolean) => Promise<void>)>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  useEffect(() => {
    if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
    let cancelled = false;
    let interval: number | undefined;
    let onVisible: (() => void) | undefined;
    import('virtual:pwa-register').then(({ registerSW }) => {
      if (cancelled) return;
      const updateSW = registerSW({
        onNeedRefresh: () => setUpdate(() => updateSW),
        onOfflineReady: () => setOfflineReady(true),
        onRegisteredSW: (_url, reg) => {
          if (!reg) return;
          const check = () => {
            if (navigator.onLine !== false && !reg.installing) void reg.update().catch(() => undefined);
          };
          interval = window.setInterval(check, CHECK_EVERY_MS);
          onVisible = () => {
            if (document.visibilityState === 'visible') check();
          };
          document.addEventListener('visibilitychange', onVisible);
        },
      });
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      if (onVisible) document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  useEffect(() => {
    if (!offlineReady) return;
    const id = window.setTimeout(() => setOfflineReady(false), 5000);
    return () => window.clearTimeout(id);
  }, [offlineReady]);
  if (update) {
    return (
      <div className="update-banner toast" role="status">
        <RefreshCw size={16} />
        <span className="toast-msg">Eine neue Version von Aline ist verfügbar.</span>
        <button type="button" onClick={async () => { await flushAll(); await update(true); }}>Jetzt aktualisieren</button>
        <button type="button" onClick={() => setUpdate(null)}>Später</button>
      </div>
    );
  }
  if (offlineReady) return <div className="update-banner toast" role="status"><span className="toast-msg">Aline ist jetzt auch offline verfügbar.</span></div>;
  return null;
}
