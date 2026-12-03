/**
 * Turns storage errors into messages people can act on. When the device (or the browser's
 * share of it) is full, IndexedDB aborts the write transaction; Dexie reports that as an
 * `AbortError` whose `inner` error is a `QuotaExceededError`. Shown raw, that reads as
 * "Transaction aborted" and says nothing about the fix.
 */
import { useEffect } from 'react';
import { useToast } from '../ui/Toast';

type ErrLike = { name?: string; message?: string; inner?: unknown; cause?: unknown };

function chain(e: unknown): ErrLike[] {
  const out: ErrLike[] = [];
  let cur: unknown = e;
  while (cur && typeof cur === 'object' && out.length < 5) {
    out.push(cur as ErrLike);
    cur = (cur as ErrLike).inner ?? (cur as ErrLike).cause;
  }
  return out;
}

const STORAGE_FULL = /quota|disk.?full|no space|storage.*full|ENOSPC/i;

/** Whether the error means the device or browser storage is full. */
export function isStorageFull(e: unknown): boolean {
  return chain(e).some((x) => x.name === 'QuotaExceededError' || STORAGE_FULL.test(x.message ?? ''));
}

/** Errors raised by IndexedDB/Dexie (as opposed to programming errors). */
export function isStorageError(e: unknown): boolean {
  const names = new Set(['AbortError', 'QuotaExceededError', 'DatabaseClosedError', 'InvalidStateError', 'TransactionInactiveError', 'UnknownError', 'OpenFailedError', 'ConstraintError', 'DataError', 'ReadOnlyError']);
  return chain(e).some((x) => !!x.name && names.has(x.name));
}

export const STORAGE_FULL_MESSAGE = 'Der Speicher des Geräts ist voll – die Änderung wurde nicht gespeichert. Schaffe Platz und versuche es erneut.';

/** User-facing German message for a failed save. */
export function saveErrorMessage(e: unknown): string {
  if (isStorageFull(e)) return STORAGE_FULL_MESSAGE;
  const deepest = chain(e).at(-1);
  if (deepest?.name === 'DatabaseClosedError' || deepest?.name === 'InvalidStateError') return 'Die Datenbank ist gerade nicht verfügbar. Lade Aline neu und versuche es erneut.';
  if (isStorageError(e)) return `Konnte nicht speichern (${deepest?.name ?? 'Fehler'}). Lade Aline neu und versuche es erneut.`;
  return `Konnte nicht speichern: ${(e as Error)?.message ?? String(e)}`;
}

/**
 * Last line of defence: storage errors from saves without their own error handling would
 * otherwise only reach the console, so the person would believe the change was saved.
 */
export function useStorageErrorToasts() {
  const toast = useToast();
  useEffect(() => {
    let last = 0;
    const onRejection = (ev: PromiseRejectionEvent) => {
      if (!isStorageError(ev.reason)) return;
      const t = Date.now();
      if (t - last < 2000) return; // one toast for a burst of failing writes
      last = t;
      toast(saveErrorMessage(ev.reason), { kind: 'error' });
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, [toast]);
}
