import { describe, expect, it } from 'vitest';
import type { Habit, HabitGroup } from '../../db/types';
import { habitAreas } from './groups';

const group = (id: string, parentId: string | null, order: number) => ({ id, name: id.toUpperCase(), parentId, order }) as HabitGroup;
const habit = (id: string, groupId: string | null, order = 0) => ({ id, groupId, order }) as Habit;

describe('habitAreas', () => {
  const groups = [group('b', null, 2), group('a', null, 1), group('a1', 'a', 1), group('a2', 'a1', 1), group('leer', null, 3)];

  it('summarises nested groups under their top-level group, in group order', () => {
    const areas = habitAreas([habit('deep', 'a2'), habit('y', 'a', 2), habit('x', 'a', 1), habit('z', 'b'), habit('lose', null)], groups);
    expect(areas.map((a) => [a.name, a.habits.map((h) => h.id)])).toEqual([['A', ['x', 'y', 'deep']], ['B', ['z']], ['Ohne Gruppe', ['lose']]]);
    expect(areas[0]!.sections.map((s) => s.path)).toEqual(['', 'A1 › A2']);
  });

  it('collects habits without a (known) group in one area', () => {
    const areas = habitAreas([habit('x', null), habit('y', 'gone')], groups);
    expect(areas).toMatchObject([{ id: 'none', name: 'Ohne Gruppe', sections: [{ path: '' }] }]);
    expect(areas[0]!.habits).toHaveLength(2);
  });
});
