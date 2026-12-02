import type { HabitGroup } from '../../db/types';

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
