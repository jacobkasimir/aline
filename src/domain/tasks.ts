import type { Priority, Task } from '../db/types';
import type { DateKey } from './dates';

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/**
 * A date-only task is overdue only once its calendar date has passed in local
 * time — never because of a UTC conversion. A task with a due time becomes
 * overdue after that local time on its due date.
 */
export function isOverdue(t: Pick<Task, 'status' | 'dueDate' | 'dueTime'>, today: DateKey, nowTime?: string): boolean {
  if (t.status !== 'open' || !t.dueDate) return false;
  if (t.dueDate < today) return true;
  if (t.dueDate === today && t.dueTime && nowTime) return t.dueTime < nowTime;
  return false;
}

export type TaskView = 'inbox' | 'today' | 'upcoming' | 'completed' | 'all' | `project:${string}`;

export function matchesView(t: Task, view: TaskView, today: DateKey): boolean {
  if (view === 'completed') return t.status === 'done';
  if (t.status === 'done') return false;
  switch (view) {
    case 'inbox':
      return t.projectId === null;
    case 'today':
      return !!t.dueDate && t.dueDate <= today;
    case 'upcoming':
      return !!t.dueDate && t.dueDate > today;
    case 'all':
      return true;
    default:
      return t.projectId === view.slice('project:'.length);
  }
}

export interface TaskFilter {
  priorities?: Priority[];
  tags?: string[];
  projectId?: string | null | 'any';
  query?: string;
  due?: 'any' | 'overdue' | 'today' | 'week' | 'none';
}

export function applyFilter(tasks: Task[], f: TaskFilter, today: DateKey, weekEnd: DateKey): Task[] {
  const q = f.query?.trim().toLowerCase();
  return tasks.filter((t) => {
    if (f.priorities?.length && !f.priorities.includes(t.priority)) return false;
    if (f.tags?.length && !f.tags.every((tag) => t.tags.includes(tag))) return false;
    if (f.projectId !== undefined && f.projectId !== 'any' && t.projectId !== f.projectId) return false;
    if (q && !`${t.title} ${t.description} ${t.tags.join(' ')}`.toLowerCase().includes(q)) return false;
    switch (f.due) {
      case 'overdue':
        return isOverdue(t, today);
      case 'today':
        return t.dueDate === today;
      case 'week':
        return !!t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd;
      case 'none':
        return !t.dueDate;
      default:
        return true;
    }
  });
}

export type TaskSort = 'manual' | 'due' | 'priority' | 'created' | 'title';

export function sortTasks(tasks: Task[], sort: TaskSort): Task[] {
  const arr = [...tasks];
  const byDue = (a: Task, b: Task) => {
    const ak = a.dueDate ? `${a.dueDate}T${a.dueTime ?? '99:99'}` : '9999';
    const bk = b.dueDate ? `${b.dueDate}T${b.dueTime ?? '99:99'}` : '9999';
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  };
  switch (sort) {
    case 'due':
      return arr.sort((a, b) => byDue(a, b) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
    case 'priority':
      return arr.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || byDue(a, b));
    case 'created':
      return arr.sort((a, b) => b.createdAt - a.createdAt);
    case 'title':
      return arr.sort((a, b) => a.title.localeCompare(b.title, 'de'));
    default:
      return arr.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }
}
