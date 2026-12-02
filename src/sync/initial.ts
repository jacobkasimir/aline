/**
 * First synchronisation and full resync.
 *
 *  A  server empty, this device has data   → upload everything (IDs and relations unchanged)
 *  B  server has data, this device is empty → download everything and replace the local starter data
 *  C  both have data                        → no automatic merge. The user must export a backup first
 *                                             and may then replace this device's data with the server's,
 *                                             or cancel and keep using the device locally.
 */
import Dexie from 'dexie';
import { db } from '../db/db';
import { SYNC_TABLE_NAMES, entityKey, tableConfig, type SyncTable } from '../../shared/sync/schema.ts';
import { PROTOCOL_VERSION, UNSET, type Change, type FieldMap, type PullResponse, type SyncStatusResponse } from '../../shared/sync/protocol.ts';
import { sanitize } from '../../shared/sync/merge.ts';
import { uuid } from '../domain/ids';
import { api } from './api';
import { getConfig, patchConfig } from './state';
import { markRemoteTransaction, type OutboxRow } from './outbox';
import { applyChanges, normaliseIncoming } from './apply';

/** Tables whose records count as "own data". Settings, starter templates and default categories do not. */
export const CONTENT_TABLES: SyncTable[] = ['tasks', 'taskSeries', 'projects', 'reminders', 'habits', 'habitGroups', 'habitLogs', 'notes', 'noteFolders', 'transactions', 'recurring', 'planned', 'budgets', 'days', 'links'];

export interface LocalSummary {
  counts: Partial<Record<SyncTable, number>>;
  hasContent: boolean;
  total: number;
}

export async function localSummary(): Promise<LocalSummary> {
  const counts: Partial<Record<SyncTable, number>> = {};
  let total = 0;
  let hasContent = false;
  for (const t of SYNC_TABLE_NAMES) {
    const n = await db.table(t).count();
    counts[t] = n;
    total += n;
    if (n && CONTENT_TABLES.includes(t)) hasContent = true;
  }
  return { counts, hasContent, total };
}

export type InitialCase = 'both-empty' | 'upload' | 'download' | 'both-have-data';

export async function assessInitial(): Promise<{ kind: InitialCase; local: LocalSummary; server: SyncStatusResponse }> {
  const [local, server] = await Promise.all([localSummary(), api<SyncStatusResponse>('/sync/status')]);
  const serverHas = server.entityCount > 0;
  const kind: InitialCase = serverHas ? (local.hasContent ? 'both-have-data' : 'download') : local.total > 0 ? 'upload' : 'both-empty';
  return { kind, local, server };
}

/** Case A: queue every local record as a creation. Relations survive because IDs are kept. */
export async function startUpload(): Promise<number> {
  let n = 0;
  await db.transaction('rw', [...SYNC_TABLE_NAMES.map((t) => db.table(t)), db.syncOutbox, db.syncState, db.syncRevs], async () => {
    const t0 = Date.now();
    for (const table of SYNC_TABLE_NAMES) {
      const key = tableConfig(table).key;
      const rows = (await db.table(table).toArray()) as FieldMap[];
      const ops: OutboxRow[] = rows.map((r) => {
        const snapshot = sanitize(table, r);
        const fields = { ...snapshot };
        delete fields[key];
        return {
          opId: uuid(),
          protocol: PROTOCOL_VERSION,
          table,
          id: String(r[key]),
          kind: 'put',
          fields,
          base: Object.fromEntries(Object.keys(fields).map((f) => [f, UNSET])),
          snapshot,
          baseRev: null,
          clientTime: t0,
          entityKey: entityKey(table, String(r[key])),
          sentAt: null,
        };
      });
      await db.syncOutbox.bulkAdd(ops);
      n += ops.length;
    }
    const cfg = await getConfig();
    await db.syncState.put({ ...cfg, initialDone: true, cursor: 0 });
  });
  return n;
}

async function downloadAll(): Promise<{ changes: Change[]; cursor: number }> {
  const all: Change[] = [];
  let cursor = 0;
  for (let page = 0; page < 10_000; page++) {
    const res = await api<PullResponse>(`/sync/pull?since=${cursor}&limit=500`);
    all.push(...res.changes);
    cursor = res.cursor;
    if (!res.more) break;
  }
  return { changes: all, cursor };
}

/**
 * Case B / C (after explicit confirmation): replaces this device's synced data with the server's,
 * in one transaction. Device-local settings (notifications, backup bookkeeping) are kept.
 */
export async function replaceLocalWithServer(): Promise<number> {
  const downloaded = await downloadAll();
  const changes = await normaliseIncoming(downloaded.changes);
  const cursor = downloaded.cursor;
  const live = changes.filter((c) => !c.deleted && c.data);
  await db.transaction('rw', [...SYNC_TABLE_NAMES.map((t) => db.table(t)), db.syncOutbox, db.syncState, db.syncRevs, db.noteRevisions], async () => {
    markRemoteTransaction(Dexie.currentTransaction!.idbtrans);
    const localSettings = (await db.settings.get('app')) as FieldMap | undefined;
    for (const t of SYNC_TABLE_NAMES) await db.table(t).clear();
    await db.noteRevisions.clear();
    await db.syncOutbox.clear();
    await db.syncRevs.clear();
    for (const t of SYNC_TABLE_NAMES) {
      const cfg = tableConfig(t);
      const rows = live
        .filter((c) => c.table === t)
        .map((c) => {
          const rec: FieldMap = { ...c.data, [cfg.key]: c.id };
          if (t === 'settings' && localSettings) for (const f of cfg.localFields) if (f in localSettings) rec[f] = localSettings[f];
          if (t === 'notes') rec.rev = 1;
          return rec;
        });
      if (rows.length) await db.table(t).bulkPut(rows);
    }
    await db.syncRevs.bulkPut(changes.map((c) => ({ key: entityKey(c.table, c.id), rev: c.rev })));
    const cfg = await getConfig();
    await db.syncState.put({ ...cfg, initialDone: true, cursor });
  });
  return live.length;
}

/**
 * After the server pruned old deletions: download the full state, apply it, and remove local
 * records that no longer exist on the server — except records with queued local changes.
 */
export async function fullResync(): Promise<void> {
  const { changes, cursor } = await downloadAll();
  const present = new Set(changes.filter((c) => !c.deleted).map((c) => entityKey(c.table, c.id)));
  for (let i = 0; i < changes.length; i += 500) await applyChanges(changes.slice(i, i + 500), 0);
  await db.transaction('rw', [...SYNC_TABLE_NAMES.map((t) => db.table(t)), db.syncOutbox, db.syncState, db.syncRevs], async () => {
    markRemoteTransaction(Dexie.currentTransaction!.idbtrans);
    const pending = new Set((await db.syncOutbox.toArray()).map((r) => r.entityKey));
    for (const t of SYNC_TABLE_NAMES) {
      const ids = (await db.table(t).toCollection().primaryKeys()) as string[];
      const gone = ids.filter((id) => !present.has(entityKey(t, id)) && !pending.has(entityKey(t, id)) && !(t === 'settings' && id === 'app'));
      if (gone.length) await db.table(t).bulkDelete(gone);
    }
    const cfg = await getConfig();
    await db.syncState.put({ ...cfg, cursor });
  });
}

/** Ends synchronisation on this device. Local data stays untouched unless the user deletes it separately. */
export async function disconnectLocally(): Promise<void> {
  await db.transaction('rw', db.syncOutbox, db.syncRevs, db.syncConflicts, db.syncState, async () => {
    await db.syncOutbox.clear();
    await db.syncRevs.clear();
    await db.syncConflicts.clear();
    await patchConfig({ enabled: false, initialDone: false, deviceId: null, cursor: 0, status: 'local-only', lastError: null, serverId: null, pairedAt: null, lastSuccessAt: null });
  });
}
