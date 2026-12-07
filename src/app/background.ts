import { useEffect } from 'react';
import { db, now } from '../db/db';
import { generateSeriesOccurrences } from '../db/services/tasks';
import { carryBudgets, generatePlanned } from '../db/services/finance';
import { needsNotification, dueAt } from '../domain/reminders';
import { monthKey, type DateKey } from '../domain/dates';
import type { AppSettings } from '../db/types';
import { reminderTag, showNotification } from './notifications';

/**
 * Claims the right to notify for a reminder atomically, so several open tabs
 * never show the same notification twice.
 */
async function claim(id: string, at: number): Promise<boolean> {
  return db.transaction('rw', db.reminders, async () => {
    const r = await db.reminders.get(id);
    if (!r || !needsNotification(r, at)) return false;
    await db.reminders.update(id, { notifiedAt: dueAt(r) });
    return true;
  });
}

export async function checkReminders(notify: boolean): Promise<void> {
  const t = now();
  const due = await db.reminders.where('status').equals('active').filter((r) => needsNotification(r, t)).toArray();
  for (const r of due) {
    if (!(await claim(r.id, t))) continue;
    if (notify) await showNotification(r.title, 'Erinnerung aus Aline', `/reminders?r=${r.id}`, reminderTag(r.id));
  }
}

/** Runs maintenance on start, on day change and when the app resumes. */
export function useBackgroundJobs(today: DateKey, settings: AppSettings) {
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        await generateSeriesOccurrences(today);
        await generatePlanned(today);
        if (settings.budgetAutoCarry) await carryBudgets(monthKey(today));
      } catch (e) {
        if (!cancelled) console.error('Hintergrundaufgabe fehlgeschlagen', e);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [today, settings.budgetAutoCarry]);

  useEffect(() => {
    const tick = () => void checkReminders(settings.notificationsEnabled).catch((e) => console.error(e));
    tick();
    const id = window.setInterval(tick, 20_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [settings.notificationsEnabled]);
}
