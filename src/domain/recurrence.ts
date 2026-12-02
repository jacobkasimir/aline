import { addDays, addMonthsClamped, diffDays, isoWeekday, parseDateKey, startOfWeek, type DateKey } from './dates';

/**
 * A recurrence rule is always evaluated relative to an anchor date (the first
 * occurrence). Occurrence n is computed directly from the anchor — never from
 * the previous (possibly clamped) occurrence — so a series anchored on the 31st
 * returns to the 31st after passing through shorter months.
 */
export type Frequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface RecurrenceRule {
  freq: Frequency;
  /** Every N units. Minimum 1. */
  interval: number;
  /** Weekly only: ISO weekdays (0 = Monday … 6 = Sunday). Empty/undefined = anchor's weekday. */
  byWeekday?: number[];
  /** Optional last date (inclusive). */
  until?: DateKey;
}

export function normalizeRule(rule: RecurrenceRule): RecurrenceRule {
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const byWeekday = rule.freq === 'weekly' && rule.byWeekday?.length ? [...new Set(rule.byWeekday)].filter((d) => d >= 0 && d <= 6).sort() : undefined;
  return { freq: rule.freq, interval, ...(byWeekday ? { byWeekday } : {}), ...(rule.until ? { until: rule.until } : {}) };
}

/** All occurrences of a rule within [from, to] (inclusive), anchored at `anchor`. */
export function occurrencesBetween(ruleIn: RecurrenceRule, anchor: DateKey, from: DateKey, to: DateKey, limit = 1000): DateKey[] {
  const rule = normalizeRule(ruleIn);
  const end = rule.until && rule.until < to ? rule.until : to;
  const start = from > anchor ? from : anchor;
  if (start > end) return [];
  const out: DateKey[] = [];

  switch (rule.freq) {
    case 'daily': {
      const offset = diffDays(start, anchor);
      const firstN = Math.ceil(offset / rule.interval);
      for (let n = firstN; out.length < limit; n++) {
        const d = addDays(anchor, n * rule.interval);
        if (d > end) break;
        out.push(d);
      }
      break;
    }
    case 'weekly': {
      const days = rule.byWeekday ?? [isoWeekday(anchor)];
      const anchorWeek = startOfWeek(anchor, 0);
      const startWeekIdx = Math.max(0, Math.floor(diffDays(startOfWeek(start, 0), anchorWeek) / 7));
      for (let w = startWeekIdx - (startWeekIdx % rule.interval); out.length < limit; w += rule.interval) {
        const weekStart = addDays(anchorWeek, w * 7);
        if (weekStart > end) break;
        for (const wd of days) {
          const d = addDays(weekStart, wd);
          if (d >= start && d <= end && d >= anchor) out.push(d);
          if (out.length >= limit) break;
        }
      }
      break;
    }
    case 'monthly':
    case 'yearly': {
      const step = rule.freq === 'monthly' ? rule.interval : rule.interval * 12;
      const anchorDay = parseDateKey(anchor).d;
      const a = parseDateKey(anchor);
      const s = parseDateKey(start);
      const monthsApart = (s.y - a.y) * 12 + (s.m - a.m);
      let n = Math.max(0, Math.floor(monthsApart / step) - 1);
      for (; out.length < limit; n++) {
        const d = addMonthsClamped(anchor, n * step, anchorDay);
        if (d > end) break;
        if (d >= start) out.push(d);
      }
      break;
    }
  }
  return out;
}

/** Next occurrence strictly after `after` (or on/after when inclusive). */
export function nextOccurrence(rule: RecurrenceRule, anchor: DateKey, after: DateKey, inclusive = false): DateKey | null {
  const from = inclusive ? after : addDays(after, 1);
  // Search window large enough for yearly rules with intervals.
  const horizon = addDays(from, 366 * Math.max(1, rule.interval) + 31);
  return occurrencesBetween(rule, anchor, from, horizon, 1)[0] ?? null;
}

/** Monthly equivalent factor (for subscription estimates). Approximation, clearly labeled in the UI. */
export function occurrencesPerYear(ruleIn: RecurrenceRule): number {
  const rule = normalizeRule(ruleIn);
  switch (rule.freq) {
    case 'daily':
      return 365 / rule.interval;
    case 'weekly':
      return (52 * (rule.byWeekday?.length ?? 1)) / rule.interval;
    case 'monthly':
      return 12 / rule.interval;
    case 'yearly':
      return 1 / rule.interval;
  }
}

export function occurrenceKey(seriesId: string, date: DateKey): string {
  return `${seriesId}|${date}`;
}
