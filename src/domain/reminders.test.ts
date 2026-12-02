import { describe, expect, it } from 'vitest';
import type { Reminder } from '../db/types';
import { acknowledge, initialSchedule, isDue, needsNotification, remindersToIcs, snooze } from './reminders';
import { zonedWallTimeToEpoch } from './dates';

const base = (p: Partial<Reminder> = {}): Reminder => ({ id: 'r', sourceType: 'standalone', title: 'X', createdAt: 0, updatedAt: 0, ...initialSchedule('2026-11-10', '08:00', 'Europe/Berlin'), ...p });

describe('reminders', () => {
  it('becomes due at wall time in its zone', () => {
    const r = base();
    expect(isDue(r, r.nextAt - 1)).toBe(false);
    expect(isDue(r, r.nextAt)).toBe(true);
  });
  it('snooze delays and re-notifies', () => {
    const r = base({ notifiedAt: 1 });
    const now = r.nextAt + 1000;
    const s = { ...r, ...snooze(now, 10) };
    expect(isDue(s, now)).toBe(false);
    expect(needsNotification(s, now + 10 * 60_000)).toBe(true);
  });
  it('one-time acknowledge completes', () => {
    expect(acknowledge(base(), Date.now()).status).toBe('done');
  });
  it('repeating reminders collapse missed occurrences after resume', () => {
    const r = base({ repeat: { freq: 'daily', interval: 1 } });
    const now = zonedWallTimeToEpoch('2026-11-15', '12:00', 'Europe/Berlin');
    const next = acknowledge(r, now);
    expect(next.occurrenceDate).toBe('2026-11-16');
    expect(next.nextAt).toBe(zonedWallTimeToEpoch('2026-11-16', '08:00', 'Europe/Berlin'));
  });
  it('keeps local time across DST', () => {
    const r = base({ date: '2026-10-24', occurrenceDate: '2026-10-24', nextAt: zonedWallTimeToEpoch('2026-10-24', '08:00', 'Europe/Berlin'), repeat: { freq: 'daily', interval: 1 } });
    const next = acknowledge(r, r.nextAt + 1);
    expect(new Date(next.nextAt!).toISOString()).toBe('2026-10-25T07:00:00.000Z');
  });
  it('exports ics', () => {
    expect(remindersToIcs([base()])).toContain('DTSTART;TZID=Europe/Berlin:20261110T080000');
  });
});
