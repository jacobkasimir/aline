import { describe, expect, it } from 'vitest';
import { nextOccurrence, occurrencesBetween } from './recurrence';

describe('recurrence', () => {
  it('daily every N days', () => {
    expect(occurrencesBetween({ freq: 'daily', interval: 3 }, '2026-01-01', '2026-01-05', '2026-01-15')).toEqual(['2026-01-07', '2026-01-10', '2026-01-13']);
  });
  it('selected weekdays, every 2 weeks', () => {
    // 2026-01-05 is a Monday
    const r = occurrencesBetween({ freq: 'weekly', interval: 2, byWeekday: [0, 3] }, '2026-01-05', '2026-01-01', '2026-01-31');
    expect(r).toEqual(['2026-01-05', '2026-01-08', '2026-01-19', '2026-01-22']);
  });
  it('weekly defaults to the anchor weekday', () => {
    expect(occurrencesBetween({ freq: 'weekly', interval: 1 }, '2026-01-07', '2026-01-01', '2026-01-21')).toEqual(['2026-01-07', '2026-01-14', '2026-01-21']);
  });
  it('monthly on the 31st clamps and returns to the 31st', () => {
    const r = occurrencesBetween({ freq: 'monthly', interval: 1 }, '2026-01-31', '2026-01-01', '2026-05-31');
    expect(r).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  });
  it('yearly on Feb 29 uses Feb 28 in non-leap years', () => {
    const r = occurrencesBetween({ freq: 'yearly', interval: 1 }, '2024-02-29', '2024-01-01', '2028-12-31');
    expect(r).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  });
  it('respects until', () => {
    expect(occurrencesBetween({ freq: 'daily', interval: 1, until: '2026-01-03' }, '2026-01-01', '2026-01-01', '2026-01-10')).toHaveLength(3);
  });
  it('next occurrence', () => {
    expect(nextOccurrence({ freq: 'monthly', interval: 1 }, '2026-01-31', '2026-02-28')).toBe('2026-03-31');
    expect(nextOccurrence({ freq: 'monthly', interval: 1 }, '2026-01-31', '2026-02-28', true)).toBe('2026-02-28');
  });
});
