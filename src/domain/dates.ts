/**
 * Calendar-date utilities.
 *
 * A "calendar date" (type `DateKey`) is a plain `YYYY-MM-DD` string with no time
 * and no time zone. All arithmetic happens on UTC midnight values internally so
 * that daylight-saving transitions can never shift a date by one day.
 *
 * A "wall time" is a local `HH:mm` string. Converting a calendar date + wall time
 * to an instant always requires an explicit IANA time zone.
 */

export type DateKey = string; // YYYY-MM-DD
export type MonthKey = string; // YYYY-MM
export type WallTime = string; // HH:mm

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 86_400_000;

export function isDateKey(value: unknown): value is DateKey {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function isWallTime(value: unknown): value is WallTime {
  return typeof value === 'string' && TIME_RE.test(value);
}

export function parseDateKey(key: DateKey): { y: number; m: number; d: number } {
  const m = DATE_RE.exec(key);
  if (!m) throw new Error(`Invalid date key: ${key}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function makeDateKey(y: number, m: number, d: number): DateKey {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 30;
}

function toUtcMs(key: DateKey): number {
  const { y, m, d } = parseDateKey(key);
  return Date.UTC(y, m - 1, d);
}

function fromUtcMs(ms: number): DateKey {
  const dt = new Date(ms);
  return makeDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Today's calendar date in the given time zone (defaults to the device zone). */
export function todayKey(now: Date = new Date(), timeZone?: string): DateKey {
  return dateKeyOfInstant(now.getTime(), timeZone);
}

export function dateKeyOfInstant(epochMs: number, timeZone?: string): DateKey {
  const parts = zonedParts(epochMs, timeZone ?? deviceTimeZone());
  return makeDateKey(parts.year, parts.month, parts.day);
}

export function addDays(key: DateKey, n: number): DateKey {
  return fromUtcMs(toUtcMs(key) + n * DAY_MS);
}

/** Adds months, clamping to the last valid day (Jan 31 + 1 month = Feb 28/29). */
export function addMonthsClamped(key: DateKey, n: number, anchorDay?: number): DateKey {
  const { y, m, d } = parseDateKey(key);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const day = Math.min(anchorDay ?? d, daysInMonth(ny, nm));
  return makeDateKey(ny, nm, day);
}

export function diffDays(a: DateKey, b: DateKey): number {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / DAY_MS);
}

export function compareDateKeys(a: DateKey, b: DateKey): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** ISO weekday: 0 = Monday … 6 = Sunday. */
export function isoWeekday(key: DateKey): number {
  const js = new Date(toUtcMs(key)).getUTCDay(); // 0 = Sunday
  return (js + 6) % 7;
}

/** weekStart: 0 = Monday … 6 = Sunday (same indexing as isoWeekday). */
export function startOfWeek(key: DateKey, weekStart = 0): DateKey {
  const offset = (isoWeekday(key) - weekStart + 7) % 7;
  return addDays(key, -offset);
}

export function weekDays(key: DateKey, weekStart = 0): DateKey[] {
  const start = startOfWeek(key, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function monthKey(key: DateKey): MonthKey {
  return key.slice(0, 7);
}

export function startOfMonth(key: DateKey): DateKey {
  return `${key.slice(0, 7)}-01`;
}

export function endOfMonth(key: DateKey): DateKey {
  const { y, m } = parseDateKey(key);
  return makeDateKey(y, m, daysInMonth(y, m));
}

export function addMonthKey(mk: MonthKey, n: number): MonthKey {
  return monthKey(addMonthsClamped(`${mk}-01`, n));
}

export function rangeDays(from: DateKey, to: DateKey): DateKey[] {
  const out: DateKey[] = [];
  for (let k = from; k <= to; k = addDays(k, 1)) out.push(k);
  return out;
}

/** Calendar grid for a month (whole weeks), respecting week start. */
export function monthGrid(mk: MonthKey, weekStart = 0): DateKey[] {
  const first = `${mk}-01`;
  const start = startOfWeek(first, weekStart);
  const last = endOfMonth(first);
  const end = addDays(startOfWeek(last, weekStart), 6);
  return rangeDays(start, end);
}

// ---------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

export function zonedParts(epochMs: number, timeZone: string): ZonedParts {
  const parts = zonedFormatter(timeZone).formatToParts(new Date(epochMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const p = zonedParts(epochMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/**
 * Converts a local wall-clock date and time in an IANA zone to an epoch instant.
 * Policy for DST edge cases:
 *  - Non-existent local times (spring-forward gap) move forward by the gap size.
 *  - Ambiguous local times (fall-back overlap) resolve to the earlier instant.
 */
export function zonedWallTimeToEpoch(date: DateKey, time: WallTime, timeZone: string): number {
  const { y, m, d } = parseDateKey(date);
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  // Two candidate offsets: those in effect around the naive guess.
  const o1 = zoneOffsetMs(naive - DAY_MS / 2, timeZone);
  const o2 = zoneOffsetMs(naive + DAY_MS / 2, timeZone);
  const candidates = [naive - o1, naive - o2].sort((a, b) => a - b);
  for (const c of candidates) {
    const p = zonedParts(c, timeZone);
    if (p.year === y && p.month === m && p.day === d && p.hour === hh && p.minute === mm) return c;
  }
  // Gap: the wall time does not exist. Use the earlier offset, which lands after the gap.
  return naive - Math.max(o1, o2) + Math.abs(o1 - o2);
}

export function wallTimeOfInstant(epochMs: number, timeZone: string): { date: DateKey; time: WallTime } {
  const p = zonedParts(epochMs, timeZone);
  return {
    date: makeDateKey(p.year, p.month, p.day),
    time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
  };
}

// ---------------------------------------------------------------------------
// Formatting (locale-aware, never shifts the calendar date)
// ---------------------------------------------------------------------------

export function formatDateKey(key: DateKey, locale: string, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(toUtcMs(key)));
}

export function formatRelativeDay(key: DateKey, today: DateKey, locale: string): string {
  const diff = diffDays(key, today);
  if (Math.abs(diff) <= 1) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(diff, 'day');
  }
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  return formatDateKey(key, locale, sameYear ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

export function weekdayNames(locale: string, weekStart = 0, style: 'short' | 'narrow' | 'long' = 'short'): string[] {
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => formatDateKey(addDays('2024-01-01', (weekStart + i) % 7), locale, { weekday: style }));
}

/** Weekday names indexed by ISO weekday (0 = Monday). */
export function isoWeekdayNames(locale: string, style: 'short' | 'narrow' | 'long' = 'short'): string[] {
  return weekdayNames(locale, 0, style);
}
