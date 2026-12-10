/**
 * Registry of pending writes (e.g. the open note) that must be flushed before reload or app switch.
 *
 * Saving is silent (like Apple Notes): there is no "Leave site?" prompt. Instead pending writes
 * are flushed as soon as the page is hidden (app switch, tab switch, lock screen) or unloaded —
 * `visibilitychange` is the last event mobile browsers reliably deliver, `pagehide` covers
 * closing/reloading on desktop.
 */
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

function flushIfDirty() {
  if (dirty.size > 0) void flushAll();
}

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushIfDirty();
  });
  window.addEventListener('pagehide', flushIfDirty);
}
