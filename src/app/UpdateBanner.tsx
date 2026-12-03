import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { flushAll } from './pendingSaves';
import { isNative } from '../platform/platform';

/**
 * Shows a non-blocking prompt when a new app version is waiting. The reload
 * only happens when the user chooses it, after pending saves are flushed.
 * Service-worker updates never touch IndexedDB.
 *
 * The native apps (Capacitor) serve the bundled files from the app package and update
 * through the app store / a new APK, so no service worker is registered there.
 */
export function UpdateBanner() {
  const [update, setUpdate] = useState<null | ((reload?: boolean) => Promise<void>)>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  useEffect(() => {
    if (isNative() || !('serviceWorker' in navigator) || import.meta.env.DEV) return;
    let cancelled = false;
    import('virtual:pwa-register').then(({ registerSW }) => {
      if (cancelled) return;
      const updateSW = registerSW({
        onNeedRefresh: () => setUpdate(() => updateSW),
        onOfflineReady: () => setOfflineReady(true),
      });
    }).catch(() => undefined);
    return () => {
      cancelled = true;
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
        <span className="toast-msg">Eine neue Version ist verfügbar.</span>
        <button type="button" onClick={async () => { await flushAll(); await update(true); }}>Aktualisieren</button>
        <button type="button" onClick={() => setUpdate(null)}>Später</button>
      </div>
    );
  }
  if (offlineReady) return <div className="update-banner toast" role="status"><span className="toast-msg">Aline ist jetzt auch offline verfügbar.</span></div>;
  return null;
}
