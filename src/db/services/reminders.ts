import { db, now } from '../db';
import type { Reminder, ReminderSource } from '../types';
import { acknowledge, initialSchedule, reschedule, snooze } from '../../domain/reminders';
import { deviceTimeZone, type DateKey, type WallTime } from '../../domain/dates';
import type { RecurrenceRule } from '../../domain/recurrence';
import { uuid } from '../../domain/ids';

export async function createReminder(input: { title: string; date: DateKey; time: WallTime; sourceType?: ReminderSource; sourceId?: string; repeat?: RecurrenceRule; timeZone?: string }): Promise<Reminder> {
  const ts = now();
  const r: Reminder = {
    id: uuid(),
    title: input.title.trim() || 'Erinnerung',
    sourceType: input.sourceType ?? 'standalone',
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    ...(input.repeat ? { repeat: input.repeat } : {}),
    ...initialSchedule(input.date, input.time, input.timeZone ?? deviceTimeZone()),
    createdAt: ts,
    updatedAt: ts,
  };
  await db.reminders.add(r);
  return r;
}

async function patch(id: string, fn: (r: Reminder) => Partial<Reminder>): Promise<void> {
  await db.transaction('rw', db.reminders, async () => {
    const r = await db.reminders.get(id);
    if (!r) return;
    const p = fn(r);
    const next = { ...r, ...p, updatedAt: now() } as Reminder;
    // Explicitly remove keys that were set to undefined.
    for (const [k, v] of Object.entries(p)) if (v === undefined) delete (next as unknown as Record<string, unknown>)[k];
    await db.reminders.put(next);
  });
}

export const dismissReminder = (id: string) => patch(id, (r) => acknowledge(r, now()));
export const snoozeReminder = (id: string, minutes: number) => patch(id, () => snooze(now(), minutes));
export const snoozeReminderUntil = (id: string, at: number) => patch(id, () => ({ snoozedUntil: at, notifiedAt: undefined }));
export const rescheduleReminder = (id: string, date: DateKey, time: WallTime) => patch(id, (r) => reschedule(r, date, time));
export const markNotified = (id: string, at: number) => patch(id, () => ({ notifiedAt: at }));
export const updateReminder = (id: string, p: Partial<Reminder>) => patch(id, () => p);

export async function deleteReminder(id: string): Promise<Reminder | undefined> {
  const r = await db.reminders.get(id);
  await db.reminders.delete(id);
  return r;
}

export async function remindersFor(sourceType: ReminderSource, sourceId: string): Promise<Reminder[]> {
  return db.reminders.where('[sourceType+sourceId]').equals([sourceType, sourceId]).toArray();
}
