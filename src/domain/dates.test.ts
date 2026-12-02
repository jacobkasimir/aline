import { describe, expect, it } from 'vitest';
import { addDays, addMonthsClamped, dateKeyOfInstant, diffDays, isDateKey, isoWeekday, monthGrid, startOfWeek, wallTimeOfInstant, zonedWallTimeToEpoch } from './dates';

describe('calendar dates', () => {
  it('validates keys including leap years', () => {
    expect(isDateKey('2024-02-29')).toBe(true);
    expect(isDateKey('2025-02-29')).toBe(false);
    expect(isDateKey('2000-02-29')).toBe(true);
    expect(isDateKey('1900-02-29')).toBe(false);
    expect(isDateKey('2026-13-01')).toBe(false);
  });
  it('adds days across DST and month/year boundaries without drift', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(diffDays('2027-01-01', '2026-01-01')).toBe(365);
  });
  it('clamps months to last valid day', () => {
    expect(addMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsClamped('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonthsClamped('2026-01-31', 2)).toBe('2026-03-31');
    expect(addMonthsClamped('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonthsClamped('2026-03-15', -3)).toBe('2025-12-15');
  });
  it('computes weekdays and week starts', () => {
    expect(isoWeekday('2026-11-30')).toBe(0); // Monday
    expect(isoWeekday('2026-11-29')).toBe(6); // Sunday
    expect(startOfWeek('2026-11-29', 0)).toBe('2026-11-23');
    expect(startOfWeek('2026-11-29', 6)).toBe('2026-11-29'); // Sunday start
    expect(monthGrid('2026-02', 0).length % 7).toBe(0);
  });
});

describe('time zones', () => {
  it('maps wall time to instants across DST in Europe/Berlin', () => {
    const winter = zonedWallTimeToEpoch('2026-01-15', '08:00', 'Europe/Berlin');
    expect(new Date(winter).toISOString()).toBe('2026-01-15T07:00:00.000Z');
    const summer = zonedWallTimeToEpoch('2026-07-15', '08:00', 'Europe/Berlin');
    expect(new Date(summer).toISOString()).toBe('2026-07-15T06:00:00.000Z');
  });
  it('moves non-existent spring-forward times forward', () => {
    const t = zonedWallTimeToEpoch('2026-03-29', '02:30', 'Europe/Berlin');
    expect(wallTimeOfInstant(t, 'Europe/Berlin')).toEqual({ date: '2026-03-29', time: '03:30' });
  });
  it('resolves ambiguous fall-back times to the earlier instant', () => {
    const t = zonedWallTimeToEpoch('2026-10-25', '02:30', 'Europe/Berlin');
    expect(new Date(t).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });
  it('derives calendar day from instant in a given zone', () => {
    const t = Date.parse('2026-11-30T23:30:00Z');
    expect(dateKeyOfInstant(t, 'Europe/Berlin')).toBe('2026-12-01');
    expect(dateKeyOfInstant(t, 'America/New_York')).toBe('2026-11-30');
  });
});
