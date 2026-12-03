import { describe, expect, it } from 'vitest';
import type { Task } from '../../db/types';
import { pickerGroups, resolveHero, visibleFocusIds } from './mainTask';

const task = (p: Partial<Task>): Task => ({ id: 'x', title: 'T', description: '', status: 'open', priority: 'medium', projectId: null, tags: [], checklist: [], order: 0, createdAt: 0, updatedAt: 0, ...p } as Task);

describe('resolveHero', () => {
  it('empty without day, intention or task', () => {
    expect(resolveHero(undefined, null)).toEqual({ kind: 'empty' });
    expect(resolveHero({ intention: '   ' }, null)).toEqual({ kind: 'empty' });
  });
  it('shows the trimmed intention', () => {
    expect(resolveHero({ intention: ' Ruhe ' }, null)).toEqual({ kind: 'intention', text: 'Ruhe' });
  });
  it('main task wins over intention', () => {
    const t = task({ id: 'a' });
    expect(resolveHero({ intention: 'Ruhe', mainTaskId: 'a' }, t)).toEqual({ kind: 'task', task: t });
  });
  it('loading while the task is not resolved yet, missing when deleted', () => {
    expect(resolveHero({ intention: '', mainTaskId: 'a' }, undefined)).toEqual({ kind: 'loading' });
    expect(resolveHero({ intention: '', mainTaskId: 'a' }, null)).toEqual({ kind: 'missing' });
  });
  it('a completed main task is still shown as task', () => {
    expect(resolveHero({ intention: '', mainTaskId: 'a' }, task({ id: 'a', status: 'done' })).kind).toBe('task');
  });
});

describe('visibleFocusIds', () => {
  it('drops the main task so it is not listed twice', () => {
    expect(visibleFocusIds(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(visibleFocusIds(['a', 'b'], undefined)).toEqual(['a', 'b']);
  });
});

describe('pickerGroups', () => {
  const today = '2026-12-02';
  const tasks = [
    task({ id: '1', title: 'Später', dueDate: '2026-12-10' }),
    task({ id: '2', title: 'Überfällig', dueDate: '2026-11-30' }),
    task({ id: '3', title: 'Ohne Datum' }),
    task({ id: '4', title: 'Heute fällig', dueDate: today }),
    task({ id: '5', title: 'Fertig', status: 'done', dueDate: today }),
  ];
  it('groups open tasks: today/overdue, upcoming, undated; skips done', () => {
    const g = pickerGroups(tasks, today, '');
    expect(g.map((x) => x.key)).toEqual(['now', 'soon', 'later']);
    expect(g[0]!.tasks.map((x) => x.id)).toEqual(['2', '4']);
    expect(g[1]!.tasks.map((x) => x.id)).toEqual(['1']);
    expect(g[2]!.tasks.map((x) => x.id)).toEqual(['3']);
  });
  it('searches case- and diacritic-insensitively and omits empty groups', () => {
    const g = pickerGroups(tasks, today, 'uberfallig');
    expect(g).toHaveLength(1);
    expect(g[0]!.tasks.map((x) => x.id)).toEqual(['2']);
    expect(pickerGroups(tasks, today, 'zzz')).toEqual([]);
  });
});
