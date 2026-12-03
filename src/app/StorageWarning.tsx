import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { formatBytes, storageStatus } from '../features/settings/storage';

/** Below this much free quota, new writes (especially images) start to fail. */
const LOW_BYTES = 80 * 1024 ** 2;
const CHECK_MS = 5 * 60_000;
const DISMISS_KEY = 'aline.storageWarningDismissed';

/** Free storage, or null when the browser does not report it. Exported for tests. */
export function freeBytes(usage: number | null, quota: number | null): number | null {
  if (usage == null || quota == null || quota <= 0) return null;
  return Math.max(0, quota - usage);
}

/**
 * Warns before saves start failing: when the device is nearly full, IndexedDB aborts every
 * write. Checked on start, every few minutes and when the app comes back to the foreground.
 * Dismissing hides it for a day.
 */
export function StorageWarning() {
  const [free, setFree] = useState<number | null>(null);
  const [hidden, setHidden] = useState(() => {
    try {
      return Date.now() - Number(localStorage.getItem(DISMISS_KEY) ?? 0) < 24 * 3600_000;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let cancelled = false;
    const check = () => void storageStatus().then((s) => { if (!cancelled) setFree(freeBytes(s.usage, s.quota)); }).catch(() => undefined);
    check();
    const id = window.setInterval(check, CHECK_MS);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  if (hidden || free == null || free >= LOW_BYTES) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch { /* only a convenience */ }
  };
  return (
    <div className="update-banner toast error" role="alert">
      <HardDrive size={16} />
      <span className="toast-msg">Der Speicher ist fast voll (noch {formatBytes(free)} frei). Neue Einträge können bald nicht mehr gespeichert werden – schaffe Platz auf dem Gerät und exportiere eine Sicherung.</span>
      <button type="button" aria-label="Hinweis ausblenden" onClick={dismiss}>×</button>
    </div>
  );
}
