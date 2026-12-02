/**
 * Habit evaluation and statistics — the single source of truth for habit
 * semantics. UI components and the dashboard must call into this module rather
 * than re-implementing any rule.
 *
 * Rules (see README for the user-facing explanation):
 *  - Future periods never count as missed.
 *  - Dates before the habit start (or after its end) do not count.
 *  - Paused dates do not count. Partially paused weeks prorate the weekly goal.
 *  - Skipped periods are excluded from the completion-rate denominator.
 *  - Unscheduled dates do not break a streak; missed/failed scheduled periods do.
 *  - The current, unfinished period never breaks a streak.
 *  - Completion rates use closed eligible periods only; no data → null.
 *  - Configuration is effective-dated: each period uses the version in force at its start.
 */
import { addDays, diffDays, isoWeekday, startOfWeek, type DateKey } from './dates';
import type { Habit, HabitLog, HabitMetric, HabitSchedule, HabitVersion } from '../db/types';

export type DayState =
  | 'inactive' // before start / after end
  | 'paused'
  | 'unscheduled'
  | 'future'
  | 'open' // scheduled (today), nothing recorded
  | 'partial' // some progress, target not reached
  | 'done'
  | 'failed' // explicitly marked unsuccessful
  | 'missed' // scheduled period ended without completion
  | 'skipped'
  | 'none'; // weekly schedules: past day without a session (not a failure)

export type PeriodState = 'done' | 'failed' | 'missed' | 'skipped' | 'excluded' | 'open' | 'partial';

export function logId(habitId: string, kind: 'day' | 'week', date: DateKey): string {
  return `${habitId}|${kind}|${date}`;
}

export function isWeeklySchedule(s: HabitSchedule): boolean {
  return s.kind === 'timesPerWeek' || s.kind === 'weeklyTarget';
}

export function versionAt(habit: Habit, date: DateKey): HabitVersion {
  let current = habit.versions[0];
  for (const v of habit.versions) {
    if (v.effectiveFrom <= date) current = v;
    else break;
  }
  if (!current) throw new Error('Habit has no configuration version');
  return current;
}

export function sortedVersions(versions: HabitVersion[]): HabitVersion[] {
  return [...versions].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
}

/**
 * Returns a new versions list applying `next` from `effectiveFrom`. Earlier
 * versions are preserved so historical expectations do not change.
 */
export function applyVersion(versions: HabitVersion[], next: HabitVersion): HabitVersion[] {
  const kept = versions.filter((v) => v.effectiveFrom < next.effectiveFrom);
  return sortedVersions([...kept, next]);
}

export function isActiveOn(habit: Habit, date: DateKey): boolean {
  return date >= habit.startDate && (!habit.endDate || date <= habit.endDate);
}

export function isPausedOn(habit: Habit, date: DateKey): boolean {
  return habit.pauses.some((p) => date >= p.from && date <= p.to);
}

/** Is this calendar day a scheduled day (day-period schedules only)? */
export function isScheduledDay(habit: Habit, date: DateKey): boolean {
  const v = versionAt(habit, date);
  const s = v.schedule;
  switch (s.kind) {
    case 'daily':
      return true;
    case 'weekdays':
      return s.days.includes(isoWeekday(date));
    case 'everyN': {
      const anchor = v.effectiveFrom > habit.startDate ? v.effectiveFrom : habit.startDate;
      const d = diffDays(date, anchor);
      return d >= 0 && d % Math.max(1, s.n) === 0;
    }
    case 'timesPerWeek':
    case 'weeklyTarget':
      return true; // any day in the week is available
  }
}

/** Primary metric (if any). */
export function primaryMetric(habit: Habit): HabitMetric | undefined {
  return habit.trackingType === 'binary' ? undefined : habit.metrics[0];
}

export function numericValue(log: HabitLog | undefined, metricId: string): number {
  const v = log?.values[metricId];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export interface MetricProgress {
  metric: HabitMetric;
  value: number;
  target?: number;
  met: boolean;
  /** 0..1 for display only — the stored value is never capped. */
  ratio: number;
}

export function metricProgress(habit: Habit, version: HabitVersion, log: HabitLog | undefined): MetricProgress[] {
  return habit.metrics
    .filter((m) => m.kind !== 'text')
    .map((m) => {
      const value = numericValue(log, m.id);
      const target = version.targets[m.id];
      const met = target !== undefined && target > 0 ? value >= target - 1e-9 : false;
      const ratio = target && target > 0 ? Math.min(1, value / target) : value > 0 ? 1 : 0;
      return { metric: m, value, target, met, ratio };
    });
}

/** Whether the measurements on a day satisfy the completion criterion (ignores overrides). */
export function measuredComplete(habit: Habit, version: HabitVersion, log: HabitLog | undefined): boolean {
  if (!log) return false;
  if (habit.trackingType === 'binary') return log.completed === true;
  const progress = metricProgress(habit, version, log);
  const gated = progress.filter((p) => p.metric.countsForCompletion && p.target !== undefined && p.target > 0);
  if (gated.length === 0) {
    const pm = primaryMetric(habit);
    return pm ? numericValue(log, pm.id) > 0 : false;
  }
  return version.completionMode === 'any' ? gated.some((p) => p.met) : gated.every((p) => p.met);
}

export function hasProgress(habit: Habit, log: HabitLog | undefined): boolean {
  if (!log) return false;
  if (log.completed) return true;
  if (log.timer && (log.timer.accumulatedMs > 0 || log.timer.runningSince)) return true;
  return habit.metrics.some((m) => m.kind !== 'text' && numericValue(log, m.id) > 0);
}

/** Day-level completion including explicit "done" override. */
export function dayComplete(habit: Habit, version: HabitVersion, log: HabitLog | undefined): boolean {
  if (log?.outcome === 'done') return true;
  if (log?.outcome === 'failed' || log?.outcome === 'skipped') return false;
  return measuredComplete(habit, version, log);
}

/** State of a single calendar day. */
export function dayState(habit: Habit, date: DateKey, log: HabitLog | undefined, today: DateKey): DayState {
  if (!isActiveOn(habit, date)) return 'inactive';
  if (isPausedOn(habit, date)) return 'paused';
  const version = versionAt(habit, date);
  const weekly = isWeeklySchedule(version.schedule);
  if (!weekly && !isScheduledDay(habit, date)) {
    // Logged progress on an unscheduled day is still shown, but never counts as missed.
    if (log && dayComplete(habit, version, log)) return 'done';
    return 'unscheduled';
  }
  if (log?.outcome === 'skipped') return 'skipped';
  if (log?.outcome === 'failed') return 'failed';
  if (dayComplete(habit, version, log)) return 'done';
  if (date > today) return 'future';
  // Explicit "in Arbeit" behaves like partial progress: open today, not achieved once the day is over.
  if (log?.outcome === 'inProgress' || hasProgress(habit, log)) return date < today && !weekly ? 'missed' : 'partial';
  if (date === today) return 'open';
  return weekly ? 'none' : 'missed';
}

export interface Period {
  kind: 'day' | 'week';
  start: DateKey;
  end: DateKey;
}

export interface PeriodResult extends Period {
  state: PeriodState;
  /** Weekly: progress toward the (prorated) requirement. */
  progress?: { value: number; required: number; unit: 'days' | 'amount' };
}

type LogIndex = Map<string, HabitLog>;

export function indexLogs(logs: HabitLog[]): LogIndex {
  return new Map(logs.map((l) => [l.id, l]));
}

function evaluateWeek(habit: Habit, weekStart: DateKey, logs: LogIndex, today: DateKey): PeriodResult {
  const end = addDays(weekStart, 6);
  const base: Period = { kind: 'week', start: weekStart, end };
  const version = versionAt(habit, weekStart < habit.startDate ? habit.startDate : weekStart);
  const s = version.schedule;
  const weekLog = logs.get(logId(habit.id, 'week', weekStart));
  let activeDays = 0;
  let doneDays = 0;
  let amount = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    if (!isActiveOn(habit, d) || isPausedOn(habit, d)) continue;
    const log = logs.get(logId(habit.id, 'day', d));
    if (log?.outcome === 'skipped') continue;
    activeDays++;
    if (s.kind === 'weeklyTarget') amount += numericValue(log, s.metricId);
    else if (dayComplete(habit, version, log)) doneDays++;
  }
  if (weekLog?.outcome === 'skipped') return { ...base, state: 'skipped' };
  if (activeDays === 0) return { ...base, state: 'excluded' };
  const closed = end < today;
  let required: number;
  let value: number;
  let unit: 'days' | 'amount';
  if (s.kind === 'weeklyTarget') {
    required = (s.target * activeDays) / 7;
    value = amount;
    unit = 'amount';
  } else {
    const times = s.kind === 'timesPerWeek' ? s.times : 1;
    required = Math.min(times, Math.ceil((times * activeDays) / 7));
    value = doneDays;
    unit = 'days';
  }
  const progress = { value, required, unit };
  if (weekLog?.outcome === 'failed') return { ...base, state: 'failed', progress };
  if (weekLog?.outcome === 'done' || value >= required - 1e-9) return { ...base, state: 'done', progress };
  if (!closed) return { ...base, state: value > 0 ? 'partial' : 'open', progress };
  return { ...base, state: 'missed', progress };
}

/**
 * Evaluates all eligible periods from the habit start up to `today` (inclusive
 * of the current, provisional period). Unscheduled days are not returned.
 */
export function evaluatePeriods(habit: Habit, logs: HabitLog[] | LogIndex, today: DateKey, weekStart = 0, from?: DateKey): PeriodResult[] {
  const idx = logs instanceof Map ? logs : indexLogs(logs);
  const out: PeriodResult[] = [];
  const last = habit.endDate && habit.endDate < today ? habit.endDate : today;
  let d = from && from > habit.startDate ? from : habit.startDate;
  while (d <= last) {
    const version = versionAt(habit, d);
    if (isWeeklySchedule(version.schedule)) {
      const ws = startOfWeek(d, weekStart);
      out.push(evaluateWeek(habit, ws, idx, today));
      d = addDays(ws, 7);
      continue;
    }
    const state = dayState(habit, d, idx.get(logId(habit.id, 'day', d)), today);
    const base: Period = { kind: 'day', start: d, end: d };
    switch (state) {
      case 'paused':
        out.push({ ...base, state: 'excluded' });
        break;
      case 'unscheduled':
      case 'inactive':
      case 'future':
        break;
      case 'none':
        out.push({ ...base, state: 'missed' });
        break;
      default:
        out.push({ ...base, state });
    }
    d = addDays(d, 1);
  }
  return out;
}

export interface HabitStats {
  currentStreak: number;
  longestStreak: number;
  /** Two-day rule: the streak survives one miss, the next period decides. */
  graceActive: boolean;
  /** null = not enough data (no closed eligible periods). */
  completionRate: number | null;
  done: number;
  missed: number;
  failed: number;
  skipped: number;
  closedEligible: number;
  current?: PeriodResult;
  periodUnit: 'day' | 'week';
}

export function computeStats(habit: Habit, logs: HabitLog[] | LogIndex, today: DateKey, weekStart = 0): HabitStats {
  const periods = evaluatePeriods(habit, logs, today, weekStart);
  let running = 0;
  let longest = 0;
  let done = 0;
  let missed = 0;
  let failed = 0;
  let skipped = 0;
  let current: PeriodResult | undefined;
  // Two-day rule: one miss after a success is tolerated ("grace"); a second miss in a row breaks the streak.
  let grace = false;
  for (const p of periods) {
    const isCurrent = p.start <= today && p.end >= today;
    if (isCurrent) current = p;
    switch (p.state) {
      case 'done':
        running++;
        grace = false;
        if (!isCurrent) done++;
        break;
      case 'missed':
      case 'failed':
        // The current period can only be 'failed' through an explicit mark.
        if (habit.twoDayRule && running > 0 && !grace) grace = true;
        else {
          running = 0;
          grace = false;
        }
        if (p.state === 'missed') missed++;
        else failed++;
        break;
      case 'skipped':
        if (!isCurrent) skipped++;
        break;
      case 'excluded':
      case 'open':
      case 'partial':
        break;
    }
    longest = Math.max(longest, running);
  }
  // An explicit failure today counts as a closed result for the rate.
  const closedEligible = done + missed + failed;
  const lastPeriod = periods[periods.length - 1];
  return {
    currentStreak: running,
    longestStreak: longest,
    graceActive: grace,
    completionRate: closedEligible > 0 ? done / closedEligible : null,
    done,
    missed,
    failed,
    skipped,
    closedEligible,
    current,
    periodUnit: lastPeriod?.kind ?? (isWeeklySchedule(versionAt(habit, today < habit.startDate ? habit.startDate : today).schedule) ? 'week' : 'day'),
  };
}

/** Is the habit relevant on the given date (for "today" checklists)? */
export function isDueOn(habit: Habit, date: DateKey): boolean {
  if (habit.archived || !isActiveOn(habit, date) || isPausedOn(habit, date)) return false;
  return isScheduledDay(habit, date);
}

/** Elapsed timer milliseconds reconstructed from persisted timestamps. */
export function timerElapsedMs(timer: { runningSince?: number; accumulatedMs: number } | undefined, now: number): number {
  if (!timer) return 0;
  const running = timer.runningSince ? Math.max(0, now - timer.runningSince) : 0;
  return timer.accumulatedMs + running;
}

/** Rounds habit quantities to avoid binary float drift from repeated increments. */
export function roundQuantity(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function scheduleLabelKey(s: HabitSchedule): string {
  return s.kind;
}

/**
 * Should the habit appear in a day's checklist? Day-schedules: when scheduled.
 * Weekly schedules: every active, unpaused day (any day can contribute).
 */
export function isRelevantOn(habit: Habit, date: DateKey): boolean {
  if (habit.archived || !isActiveOn(habit, date) || isPausedOn(habit, date)) return false;
  return isScheduledDay(habit, date);
}
