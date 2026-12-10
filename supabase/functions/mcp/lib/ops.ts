/**
 * Builds sync operations (protocol v1) for the MCP connector.
 * Pure logic: runs in Deno and in Node/Vitest.
 */
import { PROTOCOL_VERSION, UNSET, type FieldMap, type SyncOp } from '../../../../shared/sync/protocol.ts';
import { tableConfig, type SyncTable } from '../../../../shared/sync/schema.ts';

/** A stored entity as the connector read it: server revision plus synced fields. */
export type Entity = { id: string; rev: number; data: FieldMap };

const has = (o: FieldMap, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function stripLocal(table: SyncTable, data: FieldMap): FieldMap {
  const local = new Set(tableConfig(table).localFields);
  const out: FieldMap = {};
  for (const [k, v] of Object.entries(data)) if (!local.has(k) && v !== undefined) out[k] = v;
  return out;
}

/** Deep equality for JSON values (key order does not matter). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  const x = a as FieldMap;
  const y = b as FieldMap;
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => has(y, k) && same(x[k], y[k]));
}

export function createOp(table: SyncTable, id: string, data: FieldMap, opId: string, now: number): SyncOp {
  const fields = stripLocal(table, data);
  const base: FieldMap = {};
  for (const k of Object.keys(fields)) base[k] = UNSET;
  return { opId, protocol: PROTOCOL_VERSION, table, id, kind: 'put', fields, base, snapshot: { ...fields }, baseRev: null, clientTime: now };
}

/**
 * Only fields that really change are sent. A patch value of `undefined` removes the field.
 * Returns null when the patch changes nothing.
 */
export function updateOp(table: SyncTable, current: Entity, patch: FieldMap, opId: string, now: number): SyncOp | null {
  const fields: FieldMap = {};
  const base: FieldMap = {};
  const snapshot = stripLocal(table, current.data);
  const local = new Set(tableConfig(table).localFields);
  for (const k of Object.keys(patch)) {
    if (local.has(k)) continue;
    const v = patch[k];
    const removed = patch[k] === undefined;
    const present = has(current.data, k) && current.data[k] !== undefined;
    if (removed ? !present : present && same(current.data[k], v)) continue;
    fields[k] = removed ? UNSET : v;
    base[k] = present ? current.data[k] : UNSET;
    if (removed) delete snapshot[k];
    else snapshot[k] = v;
  }
  if (Object.keys(fields).length === 0) return null;
  return { opId, protocol: PROTOCOL_VERSION, table, id: current.id, kind: 'put', fields, base, snapshot, baseRev: current.rev, clientTime: now };
}

export function deleteOp(table: SyncTable, current: Entity, opId: string, now: number): SyncOp {
  return { opId, protocol: PROTOCOL_VERSION, table, id: current.id, kind: 'delete', baseRev: current.rev, clientTime: now };
}
