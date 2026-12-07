/**
 * Sync engine: push queued ops → pull server changes → refresh conflicts.
 *
 * - Exactly one run at a time per origin (Web Locks; all tabs share one queue).
 * - Pushes in bounded batches; ops are marked "sent" first and removed only after the
 *   server acknowledged them, so a lost response leads to a harmless retry (same opIds).
 * - Pull pages are applied atomically together with the cursor.
 * - Transient failures back off exponentially with jitter. Nothing here blocks the UI:
 *   local writes are already committed.
 * - Triggers: start, local change (debounced), online, app becomes visible, manual, every
 *   60 s while visible, and a Realtime signal when another device changed data (the signal
 *   carries no content; the engine then pulls incrementally). No background sync is assumed
 *   (iOS does not provide it); the catch-up pull on start/focus/reconnect covers that.
 */
import { db } from '../db/db';
import { MAX_PUSH_OPS, PROTOCOL_VERSION, type PullResponse } from '../../shared/sync/protocol.ts';
import { entityKey } from '../../shared/sync/schema.ts';
import { ApiError, isNetworkError } from './errors';
import { remote } from './remote';
import { applyChanges } from './apply';
import { getConfig, patchConfig, setStatus } from './state';
import { onOutboxChange, type OutboxRow, type SyncStatusCode } from './outbox';
import { fullResync } from './initial';

const PUSH_BYTES = 900_000;
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('aline-sync') : null;

let timer: number | undefined;
let backoffMs = 0;
let running = false;
let started = false;

function jitter(ms: number) {
  return Math.round(ms * (0.7 + Math.random() * 0.6));
}

export function requestSync(delayMs = 0) {
  if (typeof window === 'undefined') return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void runSync(), Math.max(delayMs, 0));
}

async function withLock(fn: () => Promise<void>): Promise<void> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
    return;
  }
  await locks.request('aline-sync', { ifAvailable: true }, async (lock) => {
    if (lock) await fn();
  });
}

/** `manual`: user pressed "Jetzt synchronisieren" — also retries after auth/version errors. */
export async function runSync(manual = false): Promise<void> {
  await withLock(() => cycle(manual));
}

async function pushAll(): Promise<void> {
  for (let round = 0; round < 50; round++) {
    const rows = (await db.syncOutbox.orderBy('seq').filter((r) => !r.rejected).limit(MAX_PUSH_OPS).toArray()) as OutboxRow[];
    if (!rows.length) return;
    const batch: OutboxRow[] = [];
    let bytes = 0;
    for (const r of rows) {
      const size = JSON.stringify(r).length;
      if (batch.length && bytes + size > PUSH_BYTES) break;
      batch.push(r);
      bytes += size;
    }
    const t = Date.now();
    await db.syncOutbox.bulkUpdate(batch.map((r) => ({ key: r.seq!, changes: { sentAt: r.sentAt ?? t } })));
    const ops = batch.map(({ seq: _s, entityKey: _e, sentAt: _t, rejected: _r, ...op }) => op);
    const res = await remote().push(ops);
    const byId = new Map(res.results.map((r) => [r.opId, r]));
    await db.transaction('rw', db.syncOutbox, db.syncRevs, async () => {
      for (const row of batch) {
        const r = byId.get(row.opId);
        if (!r) continue;
        if (r.status === 'rejected') {
          await db.syncOutbox.update(row.seq!, { rejected: r.reason ?? 'rejected' });
          continue;
        }
        await db.syncOutbox.delete(row.seq!);
        if (typeof r.rev === 'number') {
          const ek = entityKey(row.table, row.id);
          const cur = await db.syncRevs.get(ek);
          if (!cur || cur.rev < r.rev) await db.syncRevs.put({ key: ek, rev: r.rev });
        }
      }
    });
  }
}

async function pullAll(): Promise<void> {
  for (let page = 0; page < 1000; page++) {
    const { cursor } = await getConfig();
    let res: PullResponse;
    try {
      res = await remote().pull(cursor, 500);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'cursor-expired') {
        // The server pruned deletions this device has not seen: controlled full resync.
        await fullResync();
        return;
      }
      throw e;
    }
    if (res.changes.length) await applyChanges(res.changes, res.cursor);
    if (!res.more) return;
  }
}

async function refreshConflicts(): Promise<number> {
  const conflicts = await remote().conflicts();
  await db.transaction('rw', db.syncConflicts, async () => {
    await db.syncConflicts.clear();
    await db.syncConflicts.bulkPut(conflicts);
  });
  return conflicts.length;
}

function statusForError(e: unknown): { status: SyncStatusCode; message: string; retry: boolean } {
  if (isNetworkError(e)) {
    const offline = (e as ApiError).code === 'offline';
    return { status: offline ? 'offline' : 'unreachable', message: offline ? 'Keine Internetverbindung.' : 'Der Cloud-Dienst ist gerade nicht erreichbar.', retry: true };
  }
  if (e instanceof ApiError) {
    if (e.code === 'revoked') return { status: 'revoked', message: 'Dieses Gerät wurde auf einem anderen Gerät aus dem Konto entfernt.', retry: false };
    if (e.status === 401) return { status: 'auth-required', message: 'Die Anmeldung ist abgelaufen. Bitte melde dich erneut an — lokale Änderungen bleiben erhalten.', retry: false };
    if (e.code === 'protocol-mismatch') return { status: 'incompatible', message: 'App und Cloud verwenden unterschiedliche Sync-Versionen. Bitte die App aktualisieren.', retry: false };
    if (e.code === 'no-server') return { status: 'incompatible', message: 'Die Cloud-Datenbank ist nicht eingerichtet (Migrationen fehlen).', retry: false };
    if (e.status === 429) return { status: 'error', message: 'Zu viele Anfragen. Es wird später erneut versucht.', retry: true };
    return { status: 'error', message: `Serverfehler (${e.status}).`, retry: true };
  }
  return { status: 'error', message: 'Unerwarteter Fehler bei der Synchronisierung.', retry: true };
}

const FATAL: SyncStatusCode[] = ['revoked', 'auth-required', 'incompatible'];

async function cycle(manual: boolean): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.enabled || !cfg.initialDone) return;
  if (!manual && FATAL.includes(cfg.status)) return; // needs user action; do not hammer the server
  await patchConfig({ status: 'syncing', lastAttemptAt: Date.now() });
  try {
    await pushAll();
    await pullAll();
    const conflicts = await refreshConflicts();
    await pushAll(); // changes made while pulling
    const pending = await db.syncOutbox.filter((r) => !r.rejected).count();
    backoffMs = 0;
    await patchConfig({ status: conflicts ? 'conflicts' : pending ? 'pending' : 'up-to-date', lastError: null, ...(pending ? {} : { lastSuccessAt: Date.now() }) });
    if (pending) requestSync(2000);
  } catch (e) {
    const s = statusForError(e);
    await setStatus(s.status, s.message);
    if (s.retry) {
      backoffMs = Math.min(backoffMs ? backoffMs * 2 : 2000, 5 * 60_000);
      requestSync(jitter(backoffMs));
    }
  } finally {
    channel?.postMessage({ type: 'synced' });
  }
}

let realtimeOff: (() => void) | null = null;
let realtimeUser: string | null = null;

/**
 * Subscribes to the account's revision counter (Realtime). Another device's change bumps it and
 * this device pulls a few hundred milliseconds later. RLS restricts the stream to the own row.
 */
export async function connectRealtime(userId: string | null): Promise<void> {
  if (userId === realtimeUser) return;
  realtimeOff?.();
  realtimeOff = null;
  realtimeUser = userId;
  if (!userId) return;
  const { getClient } = await import('../cloud/client');
  const client = await getClient();
  if (realtimeUser !== userId) return;
  const channel = client
    .channel(`aline-sync-${userId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_state', filter: `user_id=eq.${userId}` }, () => requestSync(400))
    .subscribe((status) => {
      // (Re)connected: catch up on anything missed while the socket was down.
      if (status === 'SUBSCRIBED') requestSync(800);
    });
  realtimeOff = () => void client.removeChannel(channel);
}

/** Starts listeners once per tab. Safe to call when sync is not configured (it then does nothing). */
export function startSyncEngine(): () => void {
  if (started || typeof window === 'undefined') return () => {};
  started = true;
  const onLocal = () => {
    channel?.postMessage({ type: 'outbox' });
    requestSync(1500);
  };
  const offOutbox = onOutboxChange(onLocal);
  const onOnline = () => {
    backoffMs = 0;
    requestSync(300);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') requestSync(300);
  };
  const onMessage = (ev: MessageEvent) => {
    if ((ev.data as { type?: string })?.type === 'outbox') requestSync(2500);
  };
  window.addEventListener('online', onOnline);
  const onOffline = () => void getConfig().then((c) => (c.enabled ? setStatus('offline', 'Keine Internetverbindung.') : undefined));
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);
  channel?.addEventListener('message', onMessage);
  const interval = window.setInterval(() => document.visibilityState === 'visible' && requestSync(0), 60_000);
  requestSync(500);
  return () => {
    started = false;
    offOutbox();
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
    channel?.removeEventListener('message', onMessage);
    window.clearInterval(interval);
    void connectRealtime(null);
  };
}

export const SYNC_PROTOCOL = PROTOCOL_VERSION;
