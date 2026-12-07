/**
 * Local-first outbox, implemented as Dexie DBCore middleware.
 *
 * Every read-write transaction that touches a synchronised table is widened to include
 * the sync bookkeeping stores. Inside the same IndexedDB transaction the middleware reads
 * the record before the change, applies the change, and appends an operation to
 * `syncOutbox`. Either both are committed or neither — a change can never be saved
 * without being queued. Existing services stay unchanged.
 *
 * Transactions that apply data received from the server are marked and not recorded.
 */
import type { DBCore, DBCoreMutateRequest, DBCoreTable, DBCoreTransaction, Middleware } from 'dexie';
import { SYNC_TABLE_NAMES, entityKey, isBookkeeping, tableConfig, type SyncTable } from '../../shared/sync/schema.ts';
import { PROTOCOL_VERSION, UNSET, isUnset, type FieldMap, type SyncOp } from '../../shared/sync/protocol.ts';
import { same, sanitize } from '../../shared/sync/merge.ts';
import { uuid } from '../domain/ids';

export interface OutboxRow extends SyncOp {
  seq?: number;
  entityKey: string;
  /** Set when the op was handed to the network. Sent ops are never merged again (their opId may already be applied). */
  sentAt: number | null;
  /** Server refused the op as malformed (should not happen); kept for diagnostics, not resent. */
  rejected?: string;
}

export type SyncStatusCode =
  | 'local-only'
  | 'not-set-up'
  | 'connecting'
  | 'syncing'
  | 'up-to-date'
  | 'offline'
  | 'pending'
  | 'conflicts'
  | 'auth-required'
  | 'revoked'
  | 'unreachable'
  | 'incompatible'
  | 'error';

export interface SyncConfigRow {
  key: 'config';
  enabled: boolean;
  /** Initial transfer (upload / download) finished; only then are changes recorded. */
  initialDone: boolean;
  deviceId: string | null;
  deviceName: string;
  /** Cloud account (Supabase user id) this device's data is synchronised with. */
  serverId: string | null;
  /** E-mail address of that account (display only). */
  serverName: string | null;
  origin: string;
  cursor: number;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  status: SyncStatusCode;
  /** Sanitised, user-facing error detail (never tokens or payloads). */
  lastError: string | null;
  pairedAt: number | null;
  /** Number of operations queued by the first transfer (progress display). */
  transferTotal?: number;
}

export type SyncStateRow = SyncConfigRow;

const SYNCED = new Set<string>(SYNC_TABLE_NAMES);
const META_STORES = ['syncOutbox', 'syncState', 'syncRevs'];

const remoteTransactions = new WeakSet<object>();
/** Marks an IndexedDB transaction as "applying server data": its writes are not queued. */
export function markRemoteTransaction(trans: object) {
  remoteTransactions.add(trans);
}

type Listener = () => void;
const listeners = new Set<Listener>();
/** Called (asynchronously) after operations were queued in this tab. */
export function onOutboxChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const enc = (v: unknown) => (v === undefined ? UNSET : v);

/** Builds the operation for one record change, or null if nothing sync-relevant changed. */
export function makeOp(table: SyncTable, id: string, before: FieldMap | undefined, after: FieldMap | undefined, baseRev: number | null): SyncOp | null {
  const base = { opId: uuid(), protocol: PROTOCOL_VERSION, table, id, baseRev, clientTime: Date.now() } as const;
  if (!after) return before ? { ...base, kind: 'delete' } : null;
  const cfg = tableConfig(table);
  const local = new Set(cfg.localFields);
  const fields: FieldMap = {};
  const baseVals: FieldMap = {};
  let meaningful = false;
  for (const f of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
    if (local.has(f) || f === cfg.key) continue;
    const b = before?.[f];
    const a = after[f];
    if (same(b, a)) continue;
    fields[f] = enc(a);
    baseVals[f] = enc(b);
    if (!isBookkeeping(table, f)) meaningful = true;
  }
  if (!meaningful) return null;
  return { ...base, kind: 'put', fields, base: baseVals, snapshot: sanitize(table, after) };
}

/** Folds a new put into an unsent queued op for the same entity. Returns null if the result is a no-op. */
export function coalesce(prev: OutboxRow, next: SyncOp): OutboxRow | null {
  if (next.kind === 'delete') return { ...prev, ...next, fields: undefined, base: undefined, snapshot: undefined, opId: prev.opId, baseRev: prev.baseRev };
  if (prev.kind === 'delete') return null; // caller appends instead
  const fields = { ...prev.fields, ...next.fields };
  const base = { ...next.base, ...prev.base };
  for (const f of Object.keys(fields)) {
    if (same(fields[f], base[f]) || (isUnset(fields[f]) && isUnset(base[f]))) {
      delete fields[f];
      delete base[f];
    }
  }
  return { ...prev, fields, base, snapshot: next.snapshot, clientTime: next.clientTime };
}

const equalRange = (k: unknown) => ({ type: 1 as const, lower: k, upper: k, lowerOpen: false, upperOpen: false });

async function queue(down: DBCore, trans: DBCoreTransaction, table: SyncTable, id: string, before: FieldMap | undefined, after: FieldMap | undefined) {
  const outbox = down.table('syncOutbox');
  const ek = entityKey(table, id);
  const revRow = (await down.table('syncRevs').get({ trans, key: ek })) as { rev: number } | undefined;
  const op = makeOp(table, id, before, after, revRow?.rev ?? null);
  if (!op) return false;
  const idx = outbox.schema.getIndexByKeyPath('entityKey')!;
  const existing = ((await outbox.query({ trans, query: { index: idx, range: equalRange(ek) }, values: true })).result as OutboxRow[]).filter((r) => r.sentAt === null && !r.rejected);
  const last = existing[existing.length - 1];
  if (last) {
    const merged = coalesce(last, op);
    if (merged && (merged.kind === 'delete' || Object.keys(merged.fields ?? {}).length > 0)) {
      await outbox.mutate({ type: 'put', trans, values: [merged], keys: [last.seq] });
      return true;
    }
    if (merged) {
      // The change reverted the queued one completely.
      await outbox.mutate({ type: 'delete', trans, keys: [last.seq] });
      return true;
    }
  }
  const row: OutboxRow = { ...op, entityKey: ek, sentAt: null };
  await outbox.mutate({ type: 'add', trans, values: [row] });
  return true;
}

function keyOf(table: DBCoreTable, value: Record<string, unknown>): unknown {
  const kp = table.schema.primaryKey.keyPath;
  return typeof kp === 'string' ? value[kp] : undefined;
}

export const syncOutboxMiddleware: Middleware<DBCore> = {
  stack: 'dbcore',
  name: 'aline-sync-outbox',
  create(down) {
    return {
      ...down,
      transaction(stores, mode, options) {
        if (mode === 'readwrite' && stores.some((s) => SYNCED.has(s))) {
          return down.transaction([...new Set([...stores, ...META_STORES])], mode, options);
        }
        return down.transaction(stores, mode, options);
      },
      table(name) {
        const table = down.table(name);
        if (!SYNCED.has(name)) return table;
        return {
          ...table,
          async mutate(req: DBCoreMutateRequest) {
            if (remoteTransactions.has(req.trans)) return table.mutate(req);
            // Schema upgrades rewrite local data; they are not user changes (and the sync stores may not exist yet).
            if ((req.trans as unknown as IDBTransaction).mode === 'versionchange') return table.mutate(req);
            const cfg = (await down.table('syncState').get({ trans: req.trans, key: 'config' })) as SyncConfigRow | undefined;
            if (!cfg?.enabled || !cfg.initialDone) return table.mutate(req);

            let keys: unknown[];
            if (req.type === 'deleteRange') keys = (await table.query({ trans: req.trans, query: { index: table.schema.primaryKey, range: req.range }, values: false })).result;
            else if (req.type === 'delete') keys = req.keys;
            else keys = req.keys ?? req.values.map((v) => keyOf(table, v));
            const before = (await table.getMany({ trans: req.trans, keys })) as (FieldMap | undefined)[];
            const res = await table.mutate(req);
            const values = req.type === 'add' || req.type === 'put' ? req.values : null;
            let queued = false;
            for (let i = 0; i < keys.length; i++) {
              if (res.failures[i]) continue;
              const k = keys[i];
              if (typeof k !== 'string') continue;
              queued = (await queue(down, req.trans, name as SyncTable, k, before[i], values ? (values[i] as FieldMap) : undefined)) || queued;
            }
            if (queued) setTimeout(() => listeners.forEach((l) => l()), 0);
            return res;
          },
        };
      },
    };
  },
};
