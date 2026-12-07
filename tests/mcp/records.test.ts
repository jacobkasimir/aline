import { describe, expect, it } from 'vitest';
import { stableId } from '../../src/domain/ids';
import { habitLogId, newHabit, newLink, newNote, newNoteFolder, newProject, newTask, newTransaction, toMinor } from '../../supabase/functions/mcp/lib/records.ts';

const ids = { id: 'x1', now: 1000 };

describe('newTask', () => {
  it('defaults', () => {
    expect(newTask({ title: '  X  ' }, ids)).toEqual({
      id: 'x1', title: 'X', description: '', status: 'open', priority: 'medium', projectId: null,
      tags: [], checklist: [], order: 1000, createdAt: 1000, updatedAt: 1000,
    });
  });
  it('omits dueTime without dueDate', () => {
    const t = newTask({ title: 'X', dueTime: '09:00' }, ids);
    expect(t).not.toHaveProperty('dueTime');
    expect(t).not.toHaveProperty('dueDate');
    expect(newTask({ title: 'X', dueDate: '2026-12-07', dueTime: '09:00' }, ids)).toMatchObject({ dueDate: '2026-12-07', dueTime: '09:00' });
  });
  it('rejects empty titles', () => {
    expect(() => newTask({ title: '   ' }, ids)).toThrow();
  });
});

describe('newProject / newNoteFolder', () => {
  it('builds records', () => {
    expect(newProject(' P ', ids)).toEqual({ id: 'x1', name: 'P', order: 1000, archived: false, createdAt: 1000, updatedAt: 1000 });
    expect(newNoteFolder(' F ', 'p1', ids)).toEqual({ id: 'x1', name: 'F', parentId: 'p1', order: 1000, archived: false, createdAt: 1000, updatedAt: 1000 });
  });
});

describe('newNote', () => {
  it('defaults', () => {
    expect(newNote({ title: 'T' }, ids)).toEqual({
      id: 'x1', title: 'T', folderId: null, tags: [], pinned: false, favorite: false, archived: false,
      body: '', properties: {}, createdAt: 1000, updatedAt: 1000,
    });
  });
  it('truncates the title to 500 characters', () => {
    expect(newNote({ title: 'a'.repeat(600) }, ids).title).toHaveLength(500);
  });
});

describe('newHabit', () => {
  it('binary daily', () => {
    const h = newHabit({ name: ' Lesen ', startDate: '2026-12-07', trackingType: 'binary' }, ids);
    expect(h).toMatchObject({
      id: 'x1', name: 'Lesen', description: '', groupId: null, icon: '✓', startDate: '2026-12-07',
      trackingType: 'binary', metrics: [],
      versions: [{ effectiveFrom: '2026-12-07', schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' }],
      pauses: [], milestones: [], archived: false, order: 1000, createdAt: 1000, updatedAt: 1000,
    });
  });
  it('numeric with unit and target', () => {
    const h = newHabit({ name: 'Wasser', startDate: '2026-12-07', trackingType: 'numeric', unit: 'ml', target: 2000 }, ids);
    expect(h.metrics).toHaveLength(1);
    const m = (h.metrics as { id: string }[])[0]!;
    expect(h.metrics).toEqual([{ id: m.id, name: 'ml', kind: 'number', unit: 'ml', countsForCompletion: true }]);
    expect((h.versions as { targets: unknown }[])[0]!.targets).toEqual({ [m.id]: 2000 });
  });
});

describe('habitLogId', () => {
  it('joins with pipes', () => expect(habitLogId('h1', 'day', '2026-12-07')).toBe('h1|day|2026-12-07'));
});

describe('newLink', () => {
  it('uses the stable id from the PWA', () => {
    const l = newLink({ type: 'note', id: 'n1' }, { type: 'task', id: 't1' }, 5);
    expect(l.id).toBe(stableId('link', 'note:n1', 'task:t1'));
    expect(l.id).toBe('link_note:n1_task:t1');
    expect(l).toEqual({ id: 'link_note:n1_task:t1', from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' }, fromKey: 'note:n1', toKey: 'task:t1', createdAt: 5 });
  });
});

describe('newTransaction', () => {
  it('builds a record and drops empty optional fields', () => {
    expect(newTransaction({ type: 'expense', amountMinor: 1999, currency: 'EUR', title: ' Kaffee ', categoryId: null, date: '2026-12-07', notes: '' }, ids)).toEqual({
      id: 'x1', type: 'expense', amountMinor: 1999, currency: 'EUR', title: 'Kaffee', categoryId: null, date: '2026-12-07', createdAt: 1000, updatedAt: 1000,
    });
  });
  it('defaults the title', () => {
    expect(newTransaction({ type: 'income', amountMinor: 1, currency: 'EUR', title: '', categoryId: null, date: '2026-12-07' }, ids).title).toBe('Einnahme');
  });
});

describe('toMinor', () => {
  it('converts by currency decimals', () => {
    expect(toMinor(19.99, 'EUR')).toBe(1999);
    expect(toMinor(0.1 + 0.2, 'EUR')).toBe(30);
    expect(toMinor(1500, 'JPY')).toBe(1500);
  });
  it('rejects non-positive and non-finite amounts', () => {
    expect(() => toMinor(0, 'EUR')).toThrow();
    expect(() => toMinor(-5, 'EUR')).toThrow();
    expect(() => toMinor(NaN, 'EUR')).toThrow();
  });
});
