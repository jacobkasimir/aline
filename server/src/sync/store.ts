/**
 * Server-side sync store. Every operation is processed in its own write transaction:
 * entity change, change-log revision, conflict record and the idempotency entry are
 * committed together or not at all. A retried operation replays its stored result.
 */
import type { DB } from '../db/database.ts';
import { getMeta, nextRev, setMeta, tx } from '../db/database.ts';
import { applyFieldValues, mergeOp, type ServerEntity } from '../../../shared/sync/merge.ts';
import { isSyncTable, type SyncTable } from '../../../shared/sync/schema.ts';
import {
  MAX_PULL_LIMIT,
  PROTOCOL_VERSION,
  type Change,
  type ConflictField,
  type ConflictKind,
  type ConflictResolution,
  type FieldMap,
  type OpResult,
  type PullResponse,
  type SyncConflict,
  type SyncOp,
} from '../../../shared/sync/protocol.ts';
import { newId } from '../util/crypto.ts';

const MAX_ID = 300;
const MAX_OP_BYTES = 1024 * 1024;

export class CursorExpiredError extends Error {}

interface EntityRow {
  data: string | null;
  deleted: number;
  rev: number;
  updated_by: string | null;
}

function loadEntity(db: DB, table: string, id: string): ServerEntity | null {
  const r = db.prepare('SELECT data, deleted, rev, updated_by FROM entities WHERE tbl = ? AND id = ?').get(table, id) as EntityRow | undefined;
  if (!r) return null;
  return { data: r.data ? (JSON.parse(r.data) as FieldMap) : null, deleted: !!r.deleted, rev: r.rev, updatedBy: r.updated_by };
}

function writeEntity(db: DB, table: string, id: string, data: FieldMap | null, deleted: boolean, deviceId: string | null): number {
  const rev = nextRev(db);
  db.prepare(
    `INSERT INTO entities (tbl, id, data, deleted, rev, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tbl, id) DO UPDATE SET data = excluded.data, deleted = excluded.deleted, rev = excluded.rev, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).run(table, id, data ? JSON.stringify(data) : null, deleted ? 1 : 0, rev, deviceId, Date.now());
  return rev;
}

/** Gives the entity a new revision without changing it, so every device (incl. the sender) re-pulls the server state. */
function touch(db: DB, table: string, id: string): number {
  const rev = nextRev(db);
  db.prepare('UPDATE entities SET rev = ? WHERE tbl = ? AND id = ?').run(rev, table, id);
  return rev;
}

function addConflict(db: DB, table: string, entityId: string, kind: ConflictKind, fields: Record<string, ConflictField>, snapshot: FieldMap | undefined, deviceId: string): string {
  const id = newId();
  db.prepare('INSERT INTO conflicts (id, tbl, entity_id, kind, fields, snapshot, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id,
    table,
    entityId,
    kind,
    JSON.stringify(fields),
    snapshot ? JSON.stringify(snapshot) : null,
    deviceId,
    Date.now(),
  );
  return id;
}

/** Structural validation. Returns a sanitised reason or null. */
export function validateOp(op: unknown): string | null {
  if (!op || typeof op !== 'object') return 'not-an-object';
  const o = op as Partial<SyncOp>;
  if (typeof o.opId !== 'string' || o.opId.length < 8 || o.opId.length > 100) return 'op-id';
  if (o.protocol !== PROTOCOL_VERSION) return 'protocol';
  if (typeof o.table !== 'string' || !isSyncTable(o.table)) return 'table';
  if (typeof o.id !== 'string' || !o.id || o.id.length > MAX_ID) return 'id';
  if (o.kind !== 'put' && o.kind !== 'delete') return 'kind';
  if (o.baseRev !== null && (typeof o.baseRev !== 'number' || !Number.isInteger(o.baseRev) || o.baseRev < 0)) return 'base-rev';
  if (o.kind === 'put') {
    for (const m of [o.fields, o.base, o.snapshot]) if (m !== undefined && (typeof m !== 'object' || m === null || Array.isArray(m))) return 'shape';
    if (!o.fields) return 'fields';
  }
  if (JSON.stringify(op).length > MAX_OP_BYTES) return 'too-large';
  return null;
}

export function processOp(db: DB, deviceId: string, op: SyncOp): OpResult {
  return tx(db, () => {
    const prior = db.prepare('SELECT result FROM ops WHERE op_id = ?').get(op.opId) as { result: string } | undefined;
    if (prior) return { ...(JSON.parse(prior.result) as OpResult), status: 'duplicate' as const };

    const reason = validateOp(op);
    let result: OpResult;
    if (reason) {
      result = { opId: String((op as { opId?: unknown }).opId ?? ''), status: 'rejected', reason };
      return result; // invalid ops are not recorded (their id may be garbage)
    }
    const table = op.table as SyncTable;
    const current = loadEntity(db, table, op.id);
    const outcome = mergeOp(table, current, op, deviceId);

    switch (outcome.kind) {
      case 'create':
        result = { opId: op.opId, status: 'applied', rev: writeEntity(db, table, op.id, outcome.data, false, deviceId) };
        break;
      case 'update': {
        const hasConflicts = Object.keys(outcome.conflicts).length > 0;
        const conflictIds = hasConflicts ? [addConflict(db, table, op.id, 'field', outcome.conflicts, op.snapshot, deviceId)] : undefined;
        let rev = current!.rev;
        if (outcome.changed) rev = writeEntity(db, table, op.id, outcome.data, false, deviceId);
        else if (hasConflicts) rev = touch(db, table, op.id);
        result = { opId: op.opId, status: hasConflicts ? 'conflict' : 'applied', rev, ...(conflictIds ? { conflictIds } : {}) };
        break;
      }
      case 'delete': {
        const conflictIds = outcome.preserved ? [addConflict(db, table, op.id, 'delete-edit', {}, outcome.preserved, deviceId)] : undefined;
        result = { opId: op.opId, status: conflictIds ? 'conflict' : 'applied', rev: writeEntity(db, table, op.id, null, true, deviceId), ...(conflictIds ? { conflictIds } : {}) };
        break;
      }
      case 'edit-deleted':
        result = { opId: op.opId, status: 'conflict', rev: touch(db, table, op.id), conflictIds: [addConflict(db, table, op.id, 'edit-deleted', {}, outcome.preserved, deviceId)] };
        break;
      case 'noop':
        result = { opId: op.opId, status: 'applied', ...(current ? { rev: current.rev } : {}) };
        break;
    }
    db.prepare('INSERT INTO ops (op_id, device_id, received_at, result) VALUES (?, ?, ?, ?)').run(op.opId, deviceId, Date.now(), JSON.stringify(result));
    return result;
  });
}

export function push(db: DB, deviceId: string, ops: SyncOp[]): OpResult[] {
  const results = ops.map((op) => processOp(db, deviceId, op));
  db.prepare('UPDATE devices SET last_sync_at = ?, last_seen_at = ? WHERE id = ?').run(Date.now(), Date.now(), deviceId);
  return results;
}

export function pull(db: DB, since: number, limit: number): PullResponse {
  const min = Number(getMeta(db, 'min_cursor') ?? 0);
  if (since > 0 && since < min) throw new CursorExpiredError();
  const n = Math.max(1, Math.min(MAX_PULL_LIMIT, limit));
  const rows = db.prepare('SELECT tbl, id, data, deleted, rev FROM entities WHERE rev > ? ORDER BY rev LIMIT ?').all(since, n + 1) as {
    tbl: SyncTable;
    id: string;
    data: string | null;
    deleted: number;
    rev: number;
  }[];
  const page = rows.slice(0, n);
  const changes: Change[] = page.map((r) => ({ table: r.tbl, id: r.id, rev: r.rev, deleted: !!r.deleted, ...(r.data && !r.deleted ? { data: JSON.parse(r.data) as FieldMap } : {}) }));
  return { changes, cursor: page.length ? page[page.length - 1]!.rev : since, more: rows.length > n };
}

export function listConflicts(db: DB): SyncConflict[] {
  const rows = db
    .prepare('SELECT c.*, d.name AS device_name FROM conflicts c LEFT JOIN devices d ON d.id = c.device_id WHERE c.resolved_at IS NULL ORDER BY c.created_at')
    .all() as { id: string; tbl: SyncTable; entity_id: string; kind: ConflictKind; fields: string; snapshot: string | null; device_id: string; device_name: string | null; created_at: number }[];
  return rows.map((r) => ({
    id: r.id,
    table: r.tbl,
    entityId: r.entity_id,
    kind: r.kind,
    fields: JSON.parse(r.fields) as Record<string, ConflictField>,
    ...(r.snapshot ? { snapshot: JSON.parse(r.snapshot) as FieldMap } : {}),
    deviceId: r.device_id,
    deviceName: r.device_name ?? 'Unbekanntes Gerät',
    createdAt: r.created_at,
  }));
}

export function resolveConflict(db: DB, deviceId: string, id: string, resolution: ConflictResolution): 'ok' | 'not-found' | 'invalid-request' {
  return tx(db, () => {
    const c = db.prepare('SELECT * FROM conflicts WHERE id = ? AND resolved_at IS NULL').get(id) as
      | { tbl: SyncTable; entity_id: string; kind: ConflictKind; fields: string; snapshot: string | null }
      | undefined;
    if (!c) return 'not-found';
    const allowed = c.kind === 'field' ? ['server', 'device'] : ['restore', 'discard'];
    if (!allowed.includes(resolution.choice)) return 'invalid-request';
    const cur = loadEntity(db, c.tbl, c.entity_id);
    if (resolution.choice === 'device' && cur && !cur.deleted && cur.data) {
      const fields = JSON.parse(c.fields) as Record<string, ConflictField>;
      const values = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.device]));
      writeEntity(db, c.tbl, c.entity_id, applyFieldValues(cur.data, values), false, deviceId);
    }
    if (resolution.choice === 'restore' && c.snapshot) {
      writeEntity(db, c.tbl, c.entity_id, JSON.parse(c.snapshot) as FieldMap, false, deviceId);
    }
    db.prepare('UPDATE conflicts SET resolved_at = ?, resolution = ? WHERE id = ?').run(Date.now(), resolution.choice, id);
    return 'ok';
  });
}

export function syncStats(db: DB): { entityCount: number; lastRev: number; conflicts: number } {
  const entityCount = Number((db.prepare('SELECT COUNT(*) AS n FROM entities WHERE deleted = 0').get() as { n: number }).n);
  const conflicts = Number((db.prepare('SELECT COUNT(*) AS n FROM conflicts WHERE resolved_at IS NULL').get() as { n: number }).n);
  return { entityCount, lastRev: Number(getMeta(db, 'last_rev') ?? 0), conflicts };
}

/**
 * Removes tombstones older than `days`. Clients whose cursor is below the newest removed
 * revision may have missed a deletion; their next pull gets `cursor-expired` and they resync fully.
 */
export function pruneTombstones(db: DB, days: number): number {
  return tx(db, () => {
    const cutoff = Date.now() - days * 86_400_000;
    const r = db.prepare('SELECT MAX(rev) AS m, COUNT(*) AS n FROM entities WHERE deleted = 1 AND updated_at < ?').get(cutoff) as { m: number | null; n: number };
    if (!r.n) return 0;
    db.prepare('DELETE FROM entities WHERE deleted = 1 AND updated_at < ?').run(cutoff);
    setMeta(db, 'min_cursor', String(Math.max(Number(getMeta(db, 'min_cursor') ?? 0), r.m ?? 0)));
    db.prepare('DELETE FROM ops WHERE received_at < ?').run(cutoff);
    return Number(r.n);
  });
}
