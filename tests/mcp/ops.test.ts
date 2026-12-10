import { describe, expect, it } from 'vitest';
import { UNSET, PROTOCOL_VERSION } from '../../shared/sync/protocol.ts';
import { createOp, deleteOp, updateOp, type Entity } from '../../supabase/functions/mcp/lib/ops.ts';

describe('createOp', () => {
  it('strips local fields', () => {
    const op = createOp('notes', 'n1', { title: 'A', rev: 3, updatedAt: 5 }, 'op1', 99);
    expect(op).toEqual({
      opId: 'op1',
      protocol: PROTOCOL_VERSION,
      table: 'notes',
      id: 'n1',
      kind: 'put',
      fields: { title: 'A', updatedAt: 5 },
      base: { title: UNSET, updatedAt: UNSET },
      snapshot: { title: 'A', updatedAt: 5 },
      baseRev: null,
      clientTime: 99,
    });
    expect(op.fields).not.toHaveProperty('rev');
    expect(op.snapshot).not.toHaveProperty('rev');
  });
});

describe('updateOp', () => {
  const current: Entity = { id: 't1', rev: 7, data: { title: 'A', tags: ['x'], updatedAt: 10 } };

  it('sends only changed fields with base', () => {
    const op = updateOp('tasks', current, { title: 'B', tags: ['x'], updatedAt: 20 }, 'op2', 21)!;
    expect(op.kind).toBe('put');
    expect(op.fields).toEqual({ title: 'B', updatedAt: 20 });
    expect(op.base).toEqual({ title: 'A', updatedAt: 10 });
    expect(op.snapshot).toEqual({ title: 'B', tags: ['x'], updatedAt: 20 });
    expect(op.baseRev).toBe(7);
    expect(op.clientTime).toBe(21);
  });

  it('returns null for a no-op patch', () => {
    expect(updateOp('tasks', current, { title: 'A', tags: ['x'] }, 'op3', 1)).toBeNull();
  });

  it('unsets fields', () => {
    const c: Entity = { id: 't1', rev: 2, data: { title: 'A', dueDate: '2026-12-07' } };
    const op = updateOp('tasks', c, { dueDate: undefined }, 'op4', 1)!;
    expect(op.fields).toEqual({ dueDate: UNSET });
    expect(op.base).toEqual({ dueDate: '2026-12-07' });
    expect(op.snapshot).toEqual({ title: 'A' });
  });

  it('uses UNSET as base for fields that were absent', () => {
    const op = updateOp('tasks', current, { dueDate: '2026-12-08' }, 'op5', 1)!;
    expect(op.base).toEqual({ dueDate: UNSET });
  });
});

describe('deleteOp', () => {
  it('creates a delete op', () => {
    const op = deleteOp('tasks', { id: 't1', rev: 4, data: {} }, 'op6', 5);
    expect(op).toMatchObject({ kind: 'delete', table: 'tasks', id: 't1', baseRev: 4, opId: 'op6', clientTime: 5 });
  });
});
