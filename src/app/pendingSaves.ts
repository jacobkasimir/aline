/** Registry of pending writes (e.g. note autosave) that must be flushed before reload or navigation. */
const flushers = new Set<() => Promise<void>>();
const dirty = new Set<object>();

export function registerFlusher(fn: () => Promise<void>): () => void {
  flushers.add(fn);
  return () => flushers.delete(fn);
}

export function markDirty(token: object, isDirty: boolean) {
  if (isDirty) dirty.add(token);
  else dirty.delete(token);
}

export function hasPendingSaves(): boolean {
  return dirty.size > 0;
}

export async function flushAll(): Promise<void> {
  await Promise.all([...flushers].map((f) => f().catch(() => undefined)));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (dirty.size > 0) {
      void flushAll();
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
