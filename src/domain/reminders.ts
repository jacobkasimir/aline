import { addDays, deviceTimeZone, type DateKey, type WallTime, zonedWallTimeToEpoch } from './dates';
import { nextOccurrence, type RecurrenceRule } from './recurrence';
import type { Reminder } from '../db/types';

/**
 * Reminder time policy: a reminder stores a local wall-clock date and time plus
 * the IANA zone it was created in. The due instant is derived from those, so a
 * DST change keeps "08:00" at 08:00 local time in that zone.
 */
export function reminderInstant(date: DateKey, time: WallTime, timeZone: string): number {
  return zonedWallTimeToEpoch(date, time, timeZone);
}

export function dueAt(r: Pick<Reminder, 'nextAt' | 'snoozedUntil'>): number {
  return r.snoozedUntil ?? r.nextAt;
}

export function isDue(r: Reminder, now: number): boolean {
  return r.status === 'active' && dueAt(r) <= now;
}

export function initialSchedule(date: DateKey, time: WallTime, timeZone = deviceTimeZone()): Pick<Reminder, 'date' | 'time' | 'timeZone' | 'nextAt' | 'occurrenceDate' | 'status'> {
  return { date, time, timeZone, nextAt: reminderInstant(date, time, timeZone), occurrenceDate: date, status: 'active' };
}

/**
 * Acknowledge (dismiss/complete) the current occurrence. Repeating reminders
 * advance to the first occurrence after `now` — several missed occurrences
 * while the app was closed collapse into the single one that was shown.
 */
export function acknowledge(r: Reminder, now: number): Partial<Reminder> {
  if (!r.repeat) return { status: 'done', snoozedUntil: undefined };
  const next = nextAfter(r.repeat, r.date, r.occurrenceDate, r.time, r.timeZone, now);
  if (!next) return { status: 'done', snoozedUntil: undefined };
  return { occurrenceDate: next.date, nextAt: next.at, snoozedUntil: undefined, notifiedAt: undefined };
}

function nextAfter(rule: RecurrenceRule, anchor: DateKey, current: DateKey, time: WallTime, tz: string, now: number): { date: DateKey; at: number } | null {
  let d: DateKey | null = current;
  for (let i = 0; i < 2000 && d; i++) {
    d = nextOccurrence(rule, anchor, d);
    if (!d) return null;
    const at = reminderInstant(d, time, tz);
    if (at > now) return { date: d, at };
  }
  return null;
}

export function snooze(now: number, minutes: number): Partial<Reminder> {
  return { snoozedUntil: now + minutes * 60_000, notifiedAt: undefined };
}

export function reschedule(r: Reminder, date: DateKey, time: WallTime): Partial<Reminder> {
  return { date, time, nextAt: reminderInstant(date, time, r.timeZone), occurrenceDate: date, snoozedUntil: undefined, notifiedAt: undefined, status: 'active' };
}

/** Reminders that should produce a (best-effort) system notification now. */
export function needsNotification(r: Reminder, now: number): boolean {
  return isDue(r, now) && (r.notifiedAt === undefined || r.notifiedAt < dueAt(r));
}

/** Tomorrow-at-time helper for snooze presets. */
export function tomorrowAt(today: DateKey, time: WallTime, tz: string): number {
  return reminderInstant(addDays(today, 1), time, tz);
}

/** Minimal iCalendar export for selected reminders (floating local times with TZID). */
export function remindersToIcs(reminders: Reminder[], now: Date = new Date()): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Aline//Reminders//DE', 'CALSCALE:GREGORIAN'];
  for (const r of reminders) {
    const dt = `${r.occurrenceDate.replaceAll('-', '')}T${r.time.replace(':', '')}00`;
    lines.push('BEGIN:VEVENT', `UID:${r.id}@aline.local`, `DTSTAMP:${stamp}`, `DTSTART;TZID=${r.timeZone}:${dt}`, `SUMMARY:${esc(r.title)}`);
    if (r.repeat) {
      const freq = r.repeat.freq.toUpperCase();
      const days = r.repeat.byWeekday?.map((d) => ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][d]).join(',');
      lines.push(`RRULE:FREQ=${freq};INTERVAL=${r.repeat.interval}${days ? `;BYDAY=${days}` : ''}${r.repeat.until ? `;UNTIL=${r.repeat.until.replaceAll('-', '')}` : ''}`);
    }
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(r.title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
