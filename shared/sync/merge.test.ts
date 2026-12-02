// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mergeOp, applyFieldValues, same, type ServerEntity } from './merge.ts';
import { PROTOCOL_VERSION, UNSET, type SyncOp } from './protocol.ts';

const op = (p: Partial<SyncOp>): SyncOp => ({ opId: 'op-00000001', protocol: PROTOCOL_VERSION, table: 'tasks', id: 't1', kind: 'put', baseRev: 1, clientTime: 0, ...p });
const ent = (data: Record<string, unknown>, rev = 1, updatedBy = 'A', deleted = false): ServerEntity => ({ data: deleted ? null : data, deleted, rev, updatedBy });

describe('mergeOp', () => {
  it('creates a missing entity from the snapshot', () => {
    const r = mergeOp('tasks', null, op({ fields: { title: 'x' }, base: { title: UNSET }, snapshot: { id: 't1', title: 'x' } }), 'B');
    expect(r).toEqual({ kind: 'create', data: { id: 't1', title: 'x' } });
  });

  it('merges independent fields changed on two devices', () => {
    const server = ent({ id: 't1', title: 'Neu von A', priority: 'low' });
    const r = mergeOp('tasks', server, op({ fields: { priority: 'high' }, base: { priority: 'low' } }), 'B');
    expect(r).toMatchObject({ kind: 'update', changed: true, conflicts: {}, data: { title: 'Neu von A', priority: 'high' } });
  });

  it('reports a conflict when the same field changed differently, keeping the server value', () => {
    const server = ent({ id: 't1', title: 'A-Titel' });
    const r = mergeOp('tasks', server, op({ fields: { title: 'B-Titel' }, base: { title: 'Alt' } }), 'B');
    expect(r).toMatchObject({ kind: 'update', changed: false, data: { title: 'A-Titel' }, conflicts: { title: { server: 'A-Titel', device: 'B-Titel', base: 'Alt' } } });
  });

  it('does not conflict when both sides made the same change', () => {
    const r = mergeOp('tasks', ent({ id: 't1', status: 'done' }), op({ fields: { status: 'done' }, base: { status: 'open' } }), 'B');
    expect(r).toMatchObject({ kind: 'update', changed: false, conflicts: {} });
  });

  it('never lets client clocks decide: updatedAt is bookkeeping (max), not a winner', () => {
    const server = ent({ id: 't1', title: 'A', updatedAt: 5000 });
    // Device with a clock far in the future changes the title from an outdated base.
    const r = mergeOp('tasks', server, op({ fields: { title: 'B', updatedAt: 9_999_999 }, base: { title: 'Alt', updatedAt: 100 } }), 'B');
    expect(r.kind).toBe('update');
    if (r.kind !== 'update') return;
    expect(r.data.title).toBe('A');
    expect(r.conflicts.title).toBeDefined();
  });

  it('treats money fields as plain values: concurrent amount edits conflict, never add up', () => {
    const r = mergeOp('transactions', ent({ id: 'x', amountMinor: 1500 }), op({ table: 'transactions', id: 'x', fields: { amountMinor: 1700 }, base: { amountMinor: 1000 } }), 'B');
    expect(r).toMatchObject({ kind: 'update', data: { amountMinor: 1500 }, conflicts: { amountMinor: { server: 1500, device: 1700 } } });
  });

  it('merges habit metric values per key and conflicts on the same key (absolute values are never summed)', () => {
    const server = ent({ id: 'h|day|2026-12-01', values: { a: 3, b: 1 } });
    const independent = mergeOp('habitLogs', server, op({ table: 'habitLogs', id: 'h|day|2026-12-01', fields: { values: { a: 1, b: 5 } }, base: { values: { a: 1, b: 1 } } }), 'B');
    expect(independent).toMatchObject({ kind: 'update', data: { values: { a: 3, b: 5 } }, conflicts: {} });
    const clash = mergeOp('habitLogs', server, op({ table: 'habitLogs', id: 'h|day|2026-12-01', fields: { values: { a: 4, b: 1 } }, base: { values: { a: 1, b: 1 } } }), 'B');
    expect(clash).toMatchObject({ kind: 'update', data: { values: { a: 3, b: 1 } }, conflicts: { 'values.a': { server: 3, device: 4, base: 1 } } });
  });

  it('keeps immutable occurrence keys', () => {
    const r = mergeOp('tasks', ent({ id: 't1', occurrenceKey: 's|2026-12-01' }), op({ fields: { occurrenceKey: 'other' }, base: { occurrenceKey: 's|2026-12-01' } }), 'B');
    expect(r).toMatchObject({ kind: 'update', changed: false, conflicts: {}, data: { occurrenceKey: 's|2026-12-01' } });
  });

  it('ignores device-local fields', () => {
    const r = mergeOp('reminders', ent({ id: 'r', title: 'x' }), op({ table: 'reminders', id: 'r', fields: { notifiedAt: 5 }, base: { notifiedAt: UNSET } }), 'B');
    expect(r).toMatchObject({ kind: 'update', changed: false, data: { title: 'x' } });
  });

  it('identical concurrent creation of a deterministic record merges without conflict', () => {
    const data = { id: 'pl_r_2026-12-01', recurringId: 'r', occurrenceKey: 'r|2026-12-01', amountMinor: 999, status: 'planned', updatedAt: 1 };
    const r = mergeOp('planned', ent(data), op({ table: 'planned', id: data.id, fields: { ...data, updatedAt: 2 }, base: Object.fromEntries(Object.keys(data).map((k) => [k, UNSET])) }), 'B');
    expect(r).toMatchObject({ kind: 'update', conflicts: {} });
  });

  describe('deletes', () => {
    it('deletes an entity nobody else changed', () => {
      expect(mergeOp('tasks', ent({ id: 't1' }, 4, 'A'), op({ kind: 'delete', baseRev: 4 }), 'B')).toEqual({ kind: 'delete' });
    });
    it('delete vs. edit: deletes but preserves the other version for restore', () => {
      expect(mergeOp('tasks', ent({ id: 't1', title: 'neu' }, 7, 'A'), op({ kind: 'delete', baseRev: 4 }), 'B')).toEqual({ kind: 'delete', preserved: { id: 't1', title: 'neu' } });
    });
    it('edit of an entity deleted elsewhere keeps the tombstone and preserves the edit', () => {
      const r = mergeOp('tasks', ent({}, 8, 'A', true), op({ fields: { title: 'B' }, base: { title: 'A' }, snapshot: { id: 't1', title: 'B' }, baseRev: 5 }), 'B');
      expect(r).toEqual({ kind: 'edit-deleted', preserved: { id: 't1', title: 'B' } });
    });
    it('a long-offline device cannot resurrect a deleted record by re-sending old values', () => {
      const r = mergeOp('tasks', ent({}, 9, 'A', true), op({ fields: { status: 'done' }, base: { status: 'open' }, snapshot: { id: 't1', status: 'done' }, baseRev: 2 }), 'B');
      expect(r.kind).toBe('edit-deleted');
    });
    it('re-creating a deterministic record after deletion is a fresh create', () => {
      const r = mergeOp('budgets', ent({}, 9, 'A', true), op({ table: 'budgets', id: 'b', fields: { amountMinor: 5 }, base: { amountMinor: UNSET }, snapshot: { id: 'b', amountMinor: 5 }, baseRev: null }), 'B');
      expect(r).toEqual({ kind: 'create', data: { id: 'b', amountMinor: 5 } });
    });
  });
});

describe('helpers', () => {
  it('compares canonically', () => {
    expect(same({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(same(undefined, UNSET)).toBe(true);
    expect(same(null, UNSET)).toBe(false);
  });
  it('applies dotted map values', () => {
    expect(applyFieldValues({ values: { a: 1 }, title: 'x' }, { 'values.b': 2, title: UNSET })).toEqual({ values: { a: 1, b: 2 } });
  });
});
