import type { Habit, HabitGroup } from '../../db/types';

const UNGROUPED = 'Ohne Gruppe';

/** The habits directly in one group; `path` is the full group path ("Gesundheit › Sport"). */
export interface HabitSection { group: HabitGroup | null; path: string; habits: Habit[] }

/** A top-level group with everything below it. `path` of a section is relative to it ('' = the group itself). */
export interface HabitArea { id: string; name: string; habits: Habit[]; sections: HabitSection[] }

export function groupPath(groups: HabitGroup[], id: string | null): HabitGroup[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const out: HabitGroup[] = [];
  const seen = new Set<string>();
  let cur = id ? byId.get(id) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

export function childrenOf<T extends { parentId: string | null; order: number }>(items: T[], parentId: string | null): T[] {
  return items.filter((g) => g.parentId === parentId).sort((a, b) => a.order - b.order);
}

export function descendantGroupIds(groups: HabitGroup[], id: string): Set<string> {
  const out = new Set([id]);
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) if (g.parentId && out.has(g.parentId) && !out.has(g.id)) { out.add(g.id); added = true; }
  }
  return out;
}

/** Orders habits by group tree (depth-first) then by habit order. */
export function groupedHabits(habits: Habit[], groups: HabitGroup[]): HabitSection[] {
  const out: HabitSection[] = [];
  const walk = (parent: string | null) => {
    for (const g of childrenOf(groups, parent)) {
      const hs = habits.filter((h) => h.groupId === g.id).sort((a, b) => a.order - b.order);
      if (hs.length) out.push({ group: g, path: groupPath(groups, g.id).map((x) => x.name).join(' › '), habits: hs });
      walk(g.id);
    }
  };
  const loose = habits.filter((h) => !h.groupId || !groups.some((g) => g.id === h.groupId)).sort((a, b) => a.order - b.order);
  if (loose.length) out.push({ group: null, path: UNGROUPED, habits: loose });
  walk(null);
  return out;
}

/** Habits summarised by top-level group; habits without a group form an area of their own at the end. */
export function habitAreas(habits: Habit[], groups: HabitGroup[]): HabitArea[] {
  const areas = new Map<string, HabitArea>();
  for (const { group, habits: hs } of groupedHabits(habits, groups)) {
    const [root, ...below] = groupPath(groups, group?.id ?? null);
    const id = root?.id ?? 'none';
    const area = areas.get(id) ?? { id, name: root?.name ?? UNGROUPED, habits: [], sections: [] };
    area.habits.push(...hs);
    area.sections.push({ group, path: below.map((g) => g.name).join(' › '), habits: hs });
    areas.set(id, area);
  }
  return [...areas.values()].sort((a, b) => Number(a.id === 'none') - Number(b.id === 'none'));
}
