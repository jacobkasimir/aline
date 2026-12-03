import type { DayEntry, Task } from '../../db/types';
import { sortTasks } from '../../domain/tasks';

/** What the "Heute im Fokus" hero card shows. */
export type HeroState =
  | { kind: 'empty' }
  | { kind: 'intention'; text: string }
  | { kind: 'task'; task: Task }
  /** A main task is set but it no longer exists (deleted locally or on another device). */
  | { kind: 'missing' }
  | { kind: 'loading' };

/**
 * Decides the hero state. `task` is `undefined` while still loading, `null` when the id does not exist (anymore).
 * A main task takes precedence over the intention text.
 */
export function resolveHero(day: Pick<DayEntry, 'intention' | 'mainTaskId'> | undefined, task: Task | null | undefined): HeroState {
  if (day?.mainTaskId) {
    if (task === undefined) return { kind: 'loading' };
    return task ? { kind: 'task', task } : { kind: 'missing' };
  }
  const text = day?.intention?.trim() ?? '';
  return text ? { kind: 'intention', text } : { kind: 'empty' };
}

/** Focus ("Außerdem wichtig") tasks without the main task, so nothing is listed twice. */
export function visibleFocusIds(focusTaskIds: readonly string[], mainTaskId?: string): string[] {
  return focusTaskIds.filter((id) => id !== mainTaskId);
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export interface PickerGroup { key: 'now' | 'soon' | 'later'; label: string; tasks: Task[] }

/** Open tasks for the picker: today & overdue first, then upcoming, then undated; filtered by a search query. */
export function pickerGroups(tasks: readonly Task[], today: string, query: string): PickerGroup[] {
  const q = fold(query.trim());
  const open = sortTasks(tasks.filter((x) => x.status === 'open' && (!q || fold(x.title).includes(q))), 'due');
  const now = open.filter((x) => x.dueDate && x.dueDate <= today);
  const soon = open.filter((x) => x.dueDate && x.dueDate > today);
  const later = open.filter((x) => !x.dueDate);
  const groups: PickerGroup[] = [
    { key: 'now', label: 'Heute & überfällig', tasks: now },
    { key: 'soon', label: 'Demnächst', tasks: soon },
    { key: 'later', label: 'Ohne Datum', tasks: later },
  ];
  return groups.filter((g) => g.tasks.length > 0);
}
