/**
 * Central conflict rules (server side). Pure functions, unit-tested.
 *
 * Principles:
 * - Field-level three-way merge against the base the device saw. Independent fields merge.
 * - The same field changed differently on both sides is a conflict: the server value stays,
 *   the device value is preserved in the conflict record. Nothing is dropped silently.
 * - Client clocks never decide anything; `max` fields are bookkeeping only.
 * - Deletes are tombstones. Deleting something another device changed, or changing
 *   something another device deleted, keeps the other version for an explicit restore.
 */
import { isUnset, UNSET, type ConflictField, type FieldMap, type SyncOp } from './protocol.ts';
import { policyOf, tableConfig, type SyncTable } from './schema.ts';

/** Canonical JSON (sorted keys) so equal data compares equal regardless of key order. */
export function canonical(v: unknown): string {
  if (v === undefined || isUnset(v)) return '\u0000unset';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

const read = (m: FieldMap | undefined, k: string): unknown => (m && Object.prototype.hasOwnProperty.call(m, k) ? m[k] : UNSET);

function write(target: FieldMap, k: string, v: unknown) {
  if (v === undefined || isUnset(v)) delete target[k];
  else target[k] = v;
}

/** Removes device-local and undefined fields. */
export function sanitize(table: SyncTable, data: FieldMap): FieldMap {
  const local = new Set(tableConfig(table).localFields);
  const out: FieldMap = {};
  for (const [k, v] of Object.entries(data)) if (!local.has(k) && v !== undefined && !isUnset(v)) out[k] = v;
  return out;
}

export interface ServerEntity {
  data: FieldMap | null;
  deleted: boolean;
  rev: number;
  updatedBy: string | null;
}

export type MergeOutcome =
  | { kind: 'create'; data: FieldMap }
  | { kind: 'update'; data: FieldMap; changed: boolean; conflicts: Record<string, ConflictField> }
  | { kind: 'delete'; preserved?: FieldMap }
  | { kind: 'noop' }
  | { kind: 'edit-deleted'; preserved: FieldMap };

function maxOf(a: unknown, b: unknown): unknown {
  if (isUnset(a) || a === undefined || a === null) return b;
  if (isUnset(b) || b === undefined || b === null) return a;
  return (a as number | string) >= (b as number | string) ? a : b;
}

export function mergeOp(table: SyncTable, current: ServerEntity | null, op: SyncOp, deviceId: string): MergeOutcome {
  if (op.kind === 'delete') {
    if (!current || current.deleted) return { kind: 'noop' };
    const changedElsewhere = current.rev > (op.baseRev ?? 0) && current.updatedBy !== deviceId;
    return changedElsewhere && current.data ? { kind: 'delete', preserved: current.data } : { kind: 'delete' };
  }

  const fields = op.fields ?? {};
  const snapshot = sanitize(table, op.snapshot ?? fields);

  if (!current) return { kind: 'create', data: snapshot };

  if (current.deleted) {
    const freshCreate = Object.keys(fields).every((k) => isUnset(read(op.base, k)));
    const sawDeletion = op.baseRev !== null && op.baseRev >= current.rev;
    if (freshCreate || sawDeletion) return { kind: 'create', data: snapshot };
    return { kind: 'edit-deleted', preserved: snapshot };
  }

  const next: FieldMap = { ...(current.data ?? {}) };
  const conflicts: Record<string, ConflictField> = {};
  const local = new Set(tableConfig(table).localFields);
  let changed = false;

  for (const field of Object.keys(fields)) {
    if (local.has(field) || field === tableConfig(table).key) continue;
    const nv = fields[field];
    const bv = read(op.base, field);
    const sv = read(next, field);
    if (same(nv, sv)) continue;
    switch (policyOf(table, field)) {
      case 'immutable':
        if (isUnset(sv)) {
          write(next, field, nv);
          changed = true;
        }
        break;
      case 'max': {
        const m = maxOf(sv, nv);
        if (!same(m, sv)) {
          write(next, field, m);
          changed = true;
        }
        break;
      }
      case 'map': {
        const nm = (isUnset(nv) || nv === null ? {} : nv) as FieldMap;
        const bm = (isUnset(bv) || bv === null ? {} : bv) as FieldMap;
        const sm = { ...((isUnset(sv) || sv === null ? {} : sv) as FieldMap) };
        let mapChanged = false;
        for (const k of new Set([...Object.keys(nm), ...Object.keys(bm)])) {
          const n = read(nm, k);
          const b = read(bm, k);
          const s = read(sm, k);
          if (same(n, b) || same(n, s)) continue;
          if (same(s, b)) {
            write(sm, k, n);
            mapChanged = true;
          } else conflicts[`${field}.${k}`] = { server: s, device: n, base: b };
        }
        if (mapChanged) {
          next[field] = sm;
          changed = true;
        }
        break;
      }
      default:
        if (same(sv, bv)) {
          write(next, field, nv);
          changed = true;
        } else conflicts[field] = { server: sv, device: nv, base: bv };
    }
  }
  return { kind: 'update', data: next, changed, conflicts };
}

/** Applies a set of field values (dotted `field.key` for map fields) to a record. Used for conflict resolution. */
export function applyFieldValues(data: FieldMap, values: Record<string, unknown>): FieldMap {
  const next: FieldMap = { ...data };
  for (const [path, v] of Object.entries(values)) {
    const dot = path.indexOf('.');
    if (dot > 0) {
      const f = path.slice(0, dot);
      const k = path.slice(dot + 1);
      const m = { ...((next[f] as FieldMap | undefined) ?? {}) };
      write(m, k, v);
      next[f] = m;
    } else write(next, path, v);
  }
  return next;
}
