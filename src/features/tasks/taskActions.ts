/**
 * Task actions shared by swipe gestures, long-press sheets and row menus: every one of them
 * shows a toast with undo (complete, snooze to tomorrow, delete).
 */
import { useMemo } from 'react';
import type { Task } from '../../db/types';
import { deleteTasks, restoreTasks, setTaskStatus } from '../../db/services/tasks';
import { useToast } from '../../ui/Toast';
import { snoozeToTomorrow, undoSnooze } from './snooze';
import { saveErrorMessage } from '../../app/saveErrors';

export function useTaskActions(today: string) {
  const toast = useToast();
  return useMemo(() => {
    const guard = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        toast(saveErrorMessage(e), { kind: 'error' });
      }
    };
    return {
      setDone: (task: Task, done: boolean) => guard(async () => {
        await setTaskStatus(task.id, done);
        if (done) toast(`„${task.title}“ erledigt`, { undo: () => setTaskStatus(task.id, false) });
        else toast(`„${task.title}“ wieder geöffnet`, { undo: () => setTaskStatus(task.id, true) });
      }),
      snooze: (task: Task) => guard(async () => {
        const prev = await snoozeToTomorrow(task.id, today);
        toast(`„${task.title}“ auf morgen verschoben`, { undo: () => undoSnooze(task.id, prev) });
      }),
      remove: (task: Task) => guard(async () => {
        const snap = await deleteTasks([task.id]);
        toast('Aufgabe gelöscht', { undo: () => restoreTasks(snap) });
      }),
    };
  }, [toast, today]);
}

export const COMPLETE_ANIMATION_MS = 220;
