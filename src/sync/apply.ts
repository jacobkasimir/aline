/**
 * Applies server changes to the local database atomically, together with the cursor.
 *
 * Local changes that are still queued (or in flight) are never overwritten by an older
 * server state: the server record is taken as the confirmed base and the pending local
 * field changes are re-applied on top ("rebase"). A pending local delete keeps the record
 * deleted; a pending local edit keeps a record the server deleted (the server reports the
 * edit-vs-delete conflict when the edit arrives).
 */
import Dexie from 'dexie';
import { db } from '../db/db';
import { entityKey, tableConfig, type SyncTable } from '../../shared/sync/schema.ts';
import { isUnset, type Change, type FieldMap } from '../../shared/sync/protocol.ts';
import { same } from '../../shared/sync/merge.ts';
import { markRemoteTransaction, type OutboxRow } from './outbox';
import { normaliseNoteRecord, type RefTitle } from '../domain/legacyNotes';

/** Note records from devices/servers that still use the pre-v4 block format are converted on arrival. */
async function legacyResolver(): Promise<RefTitle> {
  const titles = new Map<string, { title: string; linkable: boolean }>();
  for (const n of await db.notes.toArray()) titles.set(`note:${n.id}`, { title: n.title || 'Ohne Titel', linkable: true });
  for (const t of await db.tasks.toArray()) titles.set(`task:${t.id}`, { title: t.title, linkable: true });
  return (ref) => titles.get(`${ref.type}:${ref.id}`) ?? null;
}

export async function normaliseIncoming(changes: Change[]): Promise<Change[]> {
  if (!changes.some((c) => (c.table === 'notes' || c.table === 'noteTemplates') && c.data && typeof c.data.body !== 'string')) return changes;
  const resolve = await legacyResolver();
  return changes.map((c) => ((c.table === 'notes' || c.table === 'noteTemplates') && c.data ? { ...c, data: normaliseNoteRecord(c.data, resolve) } : c));
}

const UNIQUE_OCCURRENCE = new Set<SyncTable>(['tasks', 'transactions', 'planned']);

function overlay(target: FieldMap, fields: FieldMap | undefined) {
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (isUnset(v)) delete target[k];
    else target[k] = v;
  }
}

function syncedPart(table: SyncTable, rec: FieldMap | undefined): FieldMap {
  if (!rec) return {};
  const local = new Set(tableConfig(table).localFields);
  return Object.fromEntries(Object.entries(rec).filter(([k]) => !local.has(k)));
}

async function applyOne(change: Change, pending: OutboxRow[]): Promise<void> {
  const table = db.table(change.table);
  const local = (await table.get(change.id)) as FieldMap | undefined;
  const last = pending[pending.length - 1];

  if (change.deleted) {
    if (pending.some((p) => p.kind === 'put') && last?.kind !== 'delete') return; // local edit wins locally until the server decides
    if (local) await table.delete(change.id);
    return;
  }
  if (last?.kind === 'delete') return; // stays deleted locally; the queued delete will reach the server

  const cfg = tableConfig(change.table);
  const next: FieldMap = { ...(change.data ?? {}), [cfg.key]: change.id };
  for (const f of cfg.localFields) if (local && f in local) next[f] = local[f];
  for (const p of pending) if (p.kind === 'put') overlay(next, p.fields);

  if (change.table === 'notes') {
    // Local edit counter: bump when content arrives so an open editor notices the change.
    const r = typeof local?.rev === 'number' ? local.rev : 0;
    next.rev = local && same(syncedPart('notes', local), syncedPart('notes', next)) ? r : r + 1;
  }

  if (UNIQUE_OCCURRENCE.has(change.table) && typeof next.occurrenceKey === 'string') {
    const clash = (await table.where('occurrenceKey').equals(next.occurrenceKey).first()) as FieldMap | undefined;
    if (clash && clash[cfg.key] !== change.id) {
      // Two different records for the same occurrence (pre-sync data). Keep both instead of losing one;
      // the incoming one is stored without the unique key and stays visible for the user to clean up.
      delete next.occurrenceKey;
    }
  }
  await table.put(next);
}

/** Applies one pulled page and advances the cursor in the same transaction. */
export async function applyChanges(raw: Change[], cursor: number): Promise<void> {
  const changes = await normaliseIncoming(raw);
  const tables = [...new Set(changes.map((c) => c.table))].map((t) => db.table(t));
  await db.transaction('rw', [...tables, db.syncOutbox, db.syncRevs, db.syncState], async () => {
    markRemoteTransaction(Dexie.currentTransaction!.idbtrans);
    for (const c of changes) {
      const ek = entityKey(c.table, c.id);
      const pending = (await db.syncOutbox.where('entityKey').equals(ek).sortBy('seq')) as OutboxRow[];
      await applyOne(c, pending.filter((p) => !p.rejected));
      await db.syncRevs.put({ key: ek, rev: c.rev });
    }
    const cfg = await db.syncState.get('config');
    if (cfg) await db.syncState.put({ ...cfg, cursor: Math.max(cfg.cursor, cursor) });
  });
}
