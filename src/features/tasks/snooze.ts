/**
 * "Auf morgen verschieben" with undo. Keeps the due time, moves only the date. The previous
 * due date/time and the series `detached` flag are returned so undo restores exactly that.
 */
import { db, now } from '../../db/db';
import type { Task } from '../../db/types';
import { updateTask } from '../../db/services/tasks';
import { addDays, type DateKey } from '../../domain/dates';

export interface SnoozeUndo {
  dueDate?: DateKey;
  dueTime?: string;
  detached?: boolean;
}

export function tomorrowOf(today: DateKey): DateKey {
  return addDays(today, 1);
}

/** Whether snoozing would change anything (already due tomorrow, or done → no). */
export function canSnooze(task: Pick<Task, 'status' | 'dueDate'>, today: DateKey): boolean {
  return task.status === 'open' && task.dueDate !== tomorrowOf(today);
}

export async function snoozeToTomorrow(id: string, today: DateKey): Promise<SnoozeUndo> {
  const t = await db.tasks.get(id);
  if (!t) throw new Error('Aufgabe nicht gefunden');
  const prev: SnoozeUndo = { dueDate: t.dueDate, dueTime: t.dueTime, detached: t.detached };
  await updateTask(id, { dueDate: tomorrowOf(today) });
  return prev;
}

export async function undoSnooze(id: string, prev: SnoozeUndo): Promise<void> {
  // Direct update: updateTask would mark a series occurrence as detached again.
  // Dexie removes properties that are set to undefined.
  await db.tasks.update(id, { dueDate: prev.dueDate, dueTime: prev.dueDate ? prev.dueTime : undefined, detached: prev.detached, updatedAt: now() });
}
