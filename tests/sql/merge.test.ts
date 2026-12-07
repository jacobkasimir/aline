// @vitest-environment node
/**
 * Differential test: the PL/pgSQL port (public.sync_merge) must give exactly the same outcome as
 * the TypeScript reference (shared/sync/merge.ts) for many generated situations, covering every
 * field policy (value, max, immutable, map), device-local fields, deletes and tombstones.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeOp, type ServerEntity } from '../../shared/sync/merge.ts';
import { UNSET, type FieldMap, type SyncOp } from '../../shared/sync/protocol.ts';
import type { SyncTable } from '../../shared/sync/schema.ts';
import { createDb, rpc, type Db } from './db';

let db: Db;
beforeAll(async () => {
  db = await createDb();
}, 60_000);

// Deterministic PRNG so failures are reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Kind = 'scalar' | 'map' | 'time' | 'date';
const POOLS: Record<Kind, unknown[]> = {
  scalar: [UNSET, null, 0, 1, 2, 10, 'a', 'b', '2026-01-31', true, false, ['x'], ['x', 'y'], { x: 1 }],
  map: [UNSET, null, {}, { a: 1 }, { a: 2 }, { a: 1, b: 2 }, { b: 3 }, { a: UNSET }, { a: null }],
  // `max` fields hold epoch-ms numbers or ISO dates in practice; mixed types never meet.
  time: [UNSET, null, 0, 5, 1_765_000_000_000, 1_765_000_000_001],
  date: [UNSET, null, '2026-01-31', '2026-02-28', '2026-12-01'],
};

const CASES: { table: SyncTable; fields: Record<string, Kind> }[] = [
  { table: 'tasks', fields: { title: 'scalar', status: 'scalar', createdAt: 'time', updatedAt: 'time', occurrenceKey: 'scalar', id: 'scalar' } },
  { table: 'habitLogs', fields: { values: 'map', outcome: 'scalar', updatedAt: 'time', date: 'date' } },
  { table: 'notes', fields: { body: 'scalar', properties: 'map', rev: 'scalar', updatedAt: 'time' } },
  { table: 'settings', fields: { theme: 'scalar', dismissedSuggestions: 'map', onboardingDone: 'scalar', updatedAt: 'time' } },
  { table: 'taskSeries', fields: { generatedThrough: 'date', title: 'scalar' } },
];

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

function pick<T>(r: () => number, xs: T[]): T {
  return xs[Math.floor(r() * xs.length)]!;
}

function record(r: () => number, fields: Record<string, Kind>, density = 0.7): FieldMap {
  const out: FieldMap = {};
  for (const [f, kind] of Object.entries(fields)) {
    if (r() > density) continue;
    const v = pick(r, POOLS[kind]);
    if (v !== UNSET) out[f] = v;
  }
  return out;
}

function generate(r: () => number): { table: SyncTable; current: ServerEntity | null; op: SyncOp; device: string } {
  const c = pick(r, CASES);
  const device = pick(r, ['dev-a', 'dev-b']);
  const roll = r();
  const current: ServerEntity | null =
    roll < 0.15 ? null : roll < 0.3 ? { data: null, deleted: true, rev: Math.floor(r() * 10) + 1, updatedBy: pick(r, ['dev-a', 'dev-b', null]) } : { data: record(r, c.fields), deleted: false, rev: Math.floor(r() * 10) + 1, updatedBy: pick(r, ['dev-a', 'dev-b', null]) };
  const kind = r() < 0.2 ? 'delete' : 'put';
  const baseRev = r() < 0.25 ? null : Math.floor(r() * 12);
  const op: SyncOp = { opId: `op-${Math.floor(r() * 1e9)}`, protocol: 1, table: c.table, id: 'rec-1', kind, baseRev, clientTime: 0 };
  if (kind === 'put') {
    const fields: FieldMap = {};
    const base: FieldMap = {};
    for (const [f, k] of Object.entries(c.fields)) {
      if (r() < 0.45) continue;
      fields[f] = pick(r, POOLS[k]);
      base[f] = r() < 0.5 && current?.data && f in current.data ? current.data[f] : pick(r, POOLS[k]);
    }
    op.fields = fields;
    op.base = base;
    if (r() < 0.8) op.snapshot = { ...record(r, c.fields, 0.8), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== UNSET)) };
  }
  return { table: c.table, current, op, device };
}

describe('sync_merge (PL/pgSQL) matches mergeOp (TypeScript)', () => {
  it('agrees on 1500 generated situations', async () => {
    const r = rng(20261207);
    const mismatches: unknown[] = [];
    const kinds = new Map<string, number>();
    for (let i = 0; i < 1500; i++) {
      const { table, current, op, device } = generate(r);
      const ts = json(mergeOp(table, current, json(op) as SyncOp, device));
      const sql = await rpc(db, 'sync_merge', [table, current ? json(current) : null, json(op), device]);
      const k = (ts as { kind: string }).kind + ((ts as { conflicts?: object }).conflicts && Object.keys((ts as { conflicts: object }).conflicts).length ? '+conflict' : '');
      kinds.set(k, (kinds.get(k) ?? 0) + 1);
      try {
        expect(sql).toEqual(ts);
      } catch {
        mismatches.push({ i, table, current, op, device, ts, sql });
        if (mismatches.length > 3) break;
      }
    }
    expect(mismatches).toEqual([]);
    // Every outcome kind was exercised.
    for (const k of ['create', 'update', 'update+conflict', 'delete', 'noop', 'edit-deleted']) expect(kinds.get(k) ?? 0, k).toBeGreaterThan(5);
  }, 120_000);

  it('handles the documented examples', async () => {
    const cur: ServerEntity = { data: { title: 'A', priority: 'low', updatedAt: 5 }, deleted: false, rev: 3, updatedBy: 'dev-a' };
    const op = (fields: FieldMap, base: FieldMap): SyncOp => ({ opId: 'op-000001', protocol: 1, table: 'tasks', id: 't1', kind: 'put', fields, base, baseRev: 3, clientTime: 0 });
    for (const o of [op({ title: 'B' }, { title: 'A' }), op({ title: 'B' }, { title: 'X' }), op({ updatedAt: 9 }, { updatedAt: 1 }), op({ priority: UNSET }, { priority: 'low' })]) {
      expect(await rpc(db, 'sync_merge', ['tasks', json(cur), json(o), 'dev-b'])).toEqual(json(mergeOp('tasks', cur, json(o) as SyncOp, 'dev-b')));
    }
  });
});
