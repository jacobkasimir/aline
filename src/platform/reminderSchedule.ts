import type { Reminder } from '../db/types';
import { dueAt, reminderInstant } from '../domain/reminders';
import { nextOccurrence } from '../domain/recurrence';

/**
 * Pure planning for native (OS-scheduled) reminder notifications.
 *
 * - Only `active` reminders produce notifications.
 * - The pending occurrence fires at `dueAt` (snooze wins over `nextAt`).
 * - Repeating reminders get their individual following occurrences scheduled (no OS
 *   repeat rules: recurrence semantics such as monthly-on-the-31st, weekdays, `until`
 *   and DST-stable wall times stay in one place, src/domain).
 * - The plan is bounded: at most `limit` notifications (iOS keeps only the 64 soonest
 *   pending local notifications per app) and only within `horizonDays`. The app tops
 *   the schedule up on every start and every return to the foreground.
 * - Notification ids are stable 31-bit integers derived from reminder id + occurrence,
 *   so re-planning is idempotent and only real changes touch the OS schedule.
 */
export const NOTIFICATION_LIMIT = 64;
export const HORIZON_DAYS = 35;
export const ACTION_TYPE_ID = 'ALINE_REMINDER';
export const ACTION_DONE = 'done';
export const ACTION_SNOOZE = 'snooze10';
export const SNOOZE_MINUTES = 10;

export interface PlannedNotification {
  id: number;
  reminderId: string;
  /** Occurrence key: `o:<date>` for a regular occurrence, `s:<epoch>` for a snooze. */
  key: string;
  at: number;
  title: string;
  body: string;
  /** In-app route opened when the notification is tapped. */
  url: string;
  /** Change signature: any difference means the OS entry must be replaced. */
  sig: string;
}

/** Extra payload stored with each OS notification. */
export interface NotificationExtra {
  reminderId: string;
  url: string;
  at: number;
  sig: string;
}

const BODY: Record<Reminder['sourceType'], string> = {
  task: 'Aufgabe · Erinnerung aus Aline',
  habit: 'Gewohnheit · Erinnerung aus Aline',
  note: 'Notiz · Erinnerung aus Aline',
  standalone: 'Erinnerung aus Aline',
};

/** FNV-1a 32-bit, folded into the positive Java int range (never 0). */
export function stableNotificationId(reminderId: string, key: string): number {
  const s = `${reminderId}|${key}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h & 0x7fffffff) || 1;
}

/** Where a tap on the notification leads. */
export function reminderUrl(r: Pick<Reminder, 'id' | 'sourceType' | 'sourceId'>): string {
  const sid = r.sourceId ? encodeURIComponent(r.sourceId) : '';
  if (sid && r.sourceType === 'task') return `/tasks?task=${sid}`;
  if (sid && r.sourceType === 'habit') return `/habits/${sid}`;
  if (sid && r.sourceType === 'note') return `/notes/${sid}`;
  return `/reminders?r=${encodeURIComponent(r.id)}`;
}

/** Future occurrences of one reminder within (now, until]. */
export function reminderOccurrences(r: Reminder, now: number, until: number, max = NOTIFICATION_LIMIT): { key: string; at: number }[] {
  if (r.status !== 'active') return [];
  const out: { key: string; at: number }[] = [];
  const first = dueAt(r);
  if (first > now && first <= until) out.push({ key: r.snoozedUntil !== undefined ? `s:${r.snoozedUntil}` : `o:${r.occurrenceDate}`, at: first });
  if (!r.repeat) return out;
  let d: string | null = r.occurrenceDate;
  // Bounded walk; missed occurrences (app closed for a long time) are skipped quickly.
  for (let i = 0; i < 2000 && d && out.length < max; i++) {
    d = nextOccurrence(r.repeat, r.date, d);
    if (!d) break;
    const at = reminderInstant(d, r.time, r.timeZone);
    if (at > until) break;
    if (at <= now || at <= first) continue;
    out.push({ key: `o:${d}`, at });
  }
  return out;
}

export function planNotifications(reminders: Reminder[], now: number, opts: { limit?: number; horizonDays?: number } = {}): PlannedNotification[] {
  const limit = opts.limit ?? NOTIFICATION_LIMIT;
  const until = now + (opts.horizonDays ?? HORIZON_DAYS) * 86_400_000;
  const all: PlannedNotification[] = [];
  for (const r of reminders) {
    const title = r.title.trim() || 'Erinnerung';
    const body = BODY[r.sourceType] ?? BODY.standalone;
    const url = reminderUrl(r);
    for (const o of reminderOccurrences(r, now, until, limit)) {
      all.push({ id: stableNotificationId(r.id, o.key), reminderId: r.id, key: o.key, at: o.at, title, body, url, sig: `${o.at}|${title}|${body}|${url}` });
    }
  }
  all.sort((a, b) => a.at - b.at || a.id - b.id);
  const seen = new Set<number>();
  const out: PlannedNotification[] = [];
  for (const n of all) {
    if (seen.has(n.id)) continue; // hash collision: keep the earlier one
    seen.add(n.id);
    out.push(n);
    if (out.length >= limit) break;
  }
  return out;
}

export interface ExistingNotification {
  id: number;
  extra?: Partial<NotificationExtra> | null;
}

/**
 * What to change in the OS schedule: cancel pending entries that are no longer wanted
 * (reminder done/deleted/rescheduled/out of horizon) or changed, schedule the missing ones.
 */
export function diffSchedule(pending: ExistingNotification[], desired: PlannedNotification[]): { cancel: number[]; schedule: PlannedNotification[] } {
  const want = new Map(desired.map((n) => [n.id, n]));
  const keep = new Set<number>();
  const cancel: number[] = [];
  for (const p of pending) {
    const d = want.get(p.id);
    if (d && p.extra?.sig === d.sig && !keep.has(p.id)) keep.add(p.id);
    else cancel.push(p.id);
  }
  return { cancel, schedule: desired.filter((n) => !keep.has(n.id)) };
}

/**
 * Delivered notifications that no longer describe something pending: the reminder was
 * deleted, completed, acknowledged (moved on to a later occurrence) or snoozed past it.
 */
export function staleDelivered(delivered: ExistingNotification[], reminders: Map<string, Reminder>): number[] {
  const out: number[] = [];
  for (const d of delivered) {
    const id = d.extra?.reminderId;
    if (!id) continue;
    const r = reminders.get(id);
    const at = typeof d.extra?.at === 'number' ? d.extra.at : undefined;
    if (!r || r.status !== 'active' || (at !== undefined && dueAt(r) > at)) out.push(d.id);
  }
  return out;
}
