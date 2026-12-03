import { describe, expect, it } from 'vitest';
import type { Reminder } from '../db/types';
import { initialSchedule, snooze } from '../domain/reminders';
import { zonedWallTimeToEpoch } from '../domain/dates';
import { diffSchedule, planNotifications, reminderUrl, stableNotificationId, staleDelivered, NOTIFICATION_LIMIT } from './reminderSchedule';

const TZ = 'Europe/Berlin';
const at = (d: string, t = '08:00') => zonedWallTimeToEpoch(d, t, TZ);
const rem = (p: Partial<Reminder> & { id: string }, date = '2026-12-10', time = '08:00'): Reminder => ({
  sourceType: 'standalone', title: 'X', createdAt: 0, updatedAt: 0, ...initialSchedule(date, time, TZ), ...p,
});
const NOW = at('2026-12-05', '12:00');

describe('planNotifications', () => {
  it('schedules a one-off reminder once, at its due time', () => {
    const plan = planNotifications([rem({ id: 'a', title: 'Zahnarzt' })], NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ reminderId: 'a', at: at('2026-12-10'), title: 'Zahnarzt', url: '/reminders?r=a' });
  });

  it('skips done reminders and past one-off reminders', () => {
    expect(planNotifications([rem({ id: 'a', status: 'done' })], NOW)).toEqual([]);
    expect(planNotifications([rem({ id: 'b' }, '2026-12-01')], NOW)).toEqual([]);
  });

  it('expands recurring reminders into individual occurrences within the horizon', () => {
    const r = rem({ id: 'd', repeat: { freq: 'daily', interval: 1 } }, '2026-12-06');
    const plan = planNotifications([r], NOW, { horizonDays: 7 });
    expect(plan.map((n) => n.at)).toEqual(['06', '07', '08', '09', '10', '11', '12'].map((d) => at(`2026-12-${d}`)));
    expect(new Set(plan.map((n) => n.id)).size).toBe(plan.length);
  });

  it('respects weekly weekdays and until', () => {
    // Mondays and Thursdays until 2026-12-17.
    const r = rem({ id: 'w', repeat: { freq: 'weekly', interval: 1, byWeekday: [0, 3], until: '2026-12-17' } }, '2026-12-07');
    expect(planNotifications([r], NOW).map((n) => n.key)).toEqual(['o:2026-12-07', 'o:2026-12-10', 'o:2026-12-14', 'o:2026-12-17']);
  });

  it('continues a series whose current occurrence was missed', () => {
    const r = rem({ id: 'm', repeat: { freq: 'daily', interval: 1 } }, '2026-11-01');
    const plan = planNotifications([r], NOW, { horizonDays: 2 });
    expect(plan.map((n) => n.key)).toEqual(['o:2026-12-06', 'o:2026-12-07']);
  });

  it('uses the snooze time for the pending occurrence', () => {
    const base = rem({ id: 's' }, '2026-12-05', '11:00');
    const snoozed = { ...base, ...snooze(NOW, 10) } as Reminder;
    const plan = planNotifications([snoozed], NOW);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.at).toBe(NOW + 10 * 60_000);
    expect(plan[0]!.key).toBe(`s:${NOW + 10 * 60_000}`);
  });

  it('keeps DST-stable wall times', () => {
    const r = rem({ id: 'dst', repeat: { freq: 'daily', interval: 1 } }, '2027-03-27');
    const plan = planNotifications([r], at('2027-03-26', '12:00'), { horizonDays: 3 });
    expect(plan.map((n) => new Date(n.at).toISOString())).toEqual(['2027-03-27T07:00:00.000Z', '2027-03-28T06:00:00.000Z', '2027-03-29T06:00:00.000Z']);
  });

  it('caps the plan at the iOS limit, soonest first', () => {
    const many = Array.from({ length: 10 }, (_, i) => rem({ id: `r${i}`, repeat: { freq: 'daily', interval: 1 } }, '2026-12-06', `0${i}:30`));
    const plan = planNotifications(many, NOW);
    expect(plan).toHaveLength(NOTIFICATION_LIMIT);
    expect([...plan].sort((a, b) => a.at - b.at)).toEqual(plan);
    const last = plan[plan.length - 1]!.at;
    expect(planNotifications(many, NOW, { limit: 1000 }).filter((n) => n.at < last).length).toBeLessThan(NOTIFICATION_LIMIT);
  });

  it('links task, habit and note reminders to their source', () => {
    expect(reminderUrl({ id: 'r', sourceType: 'task', sourceId: 't1' })).toBe('/tasks?task=t1');
    expect(reminderUrl({ id: 'r', sourceType: 'habit', sourceId: 'h1' })).toBe('/habits/h1');
    expect(reminderUrl({ id: 'r', sourceType: 'note', sourceId: 'n1' })).toBe('/notes/n1');
    const plan = planNotifications([rem({ id: 'h', sourceType: 'habit', sourceId: 'h1', title: 'Lesen' })], NOW);
    expect(plan[0]).toMatchObject({ url: '/habits/h1', body: 'Gewohnheit · Erinnerung aus Aline' });
  });
});

describe('ids', () => {
  it('are stable, positive 31-bit integers', () => {
    const a = stableNotificationId('abc', 'o:2026-12-10');
    expect(a).toBe(stableNotificationId('abc', 'o:2026-12-10'));
    expect(a).not.toBe(stableNotificationId('abc', 'o:2026-12-11'));
    expect(Number.isInteger(a) && a > 0 && a <= 0x7fffffff).toBe(true);
  });

  it('do not change when re-planning later', () => {
    const r = rem({ id: 'd', repeat: { freq: 'daily', interval: 1 } }, '2026-12-06');
    const p1 = planNotifications([r], NOW, { horizonDays: 5 });
    const p2 = planNotifications([r], NOW + 86_400_000, { horizonDays: 5 });
    expect(p2.slice(0, 3).map((n) => n.id)).toEqual(p1.slice(1, 4).map((n) => n.id));
  });
});

describe('diffSchedule', () => {
  const r = rem({ id: 'a', repeat: { freq: 'daily', interval: 1 } }, '2026-12-06');
  const plan = planNotifications([r], NOW, { horizonDays: 3 });
  const pendingOf = (ns: typeof plan) => ns.map((n) => ({ id: n.id, extra: { reminderId: n.reminderId, sig: n.sig, at: n.at, url: n.url } }));

  it('is a no-op when the OS already has the plan', () => {
    expect(diffSchedule(pendingOf(plan), plan)).toEqual({ cancel: [], schedule: [] });
  });

  it('schedules everything initially', () => {
    expect(diffSchedule([], plan).schedule).toEqual(plan);
  });

  it('cancels everything of a deleted / completed reminder', () => {
    expect(diffSchedule(pendingOf(plan), []).cancel.sort()).toEqual(plan.map((n) => n.id).sort());
  });

  it('replaces entries whose time or title changed', () => {
    const renamed = planNotifications([{ ...r, title: 'Neu' }], NOW, { horizonDays: 3 });
    const d = diffSchedule(pendingOf(plan), renamed);
    expect(d.cancel.sort()).toEqual(plan.map((n) => n.id).sort());
    expect(d.schedule).toEqual(renamed);
  });

  it('cancels unknown pending entries (e.g. without extra data)', () => {
    expect(diffSchedule([{ id: 42 }], plan)).toEqual({ cancel: [42], schedule: plan });
  });
});

describe('staleDelivered', () => {
  it('removes delivered notifications of acknowledged, snoozed, completed or deleted reminders', () => {
    const live = rem({ id: 'live' }, '2026-12-05', '08:00');
    const acked = rem({ id: 'acked', repeat: { freq: 'daily', interval: 1 }, occurrenceDate: '2026-12-06', nextAt: at('2026-12-06') }, '2026-12-01');
    const map = new Map([live, acked].map((r) => [r.id, r]));
    const delivered = [
      { id: 1, extra: { reminderId: 'live', at: at('2026-12-05') } },
      { id: 2, extra: { reminderId: 'acked', at: at('2026-12-05') } },
      { id: 3, extra: { reminderId: 'gone', at: at('2026-12-05') } },
      { id: 4 },
    ];
    expect(staleDelivered(delivered, map)).toEqual([2, 3]);
  });
});
