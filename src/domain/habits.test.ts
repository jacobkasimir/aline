import { describe, expect, it } from 'vitest';
import type { Habit, HabitLog, HabitSchedule } from '../db/types';
import { applyVersion, computeStats, dayState, evaluatePeriods, logId, measuredComplete, timerElapsedMs, versionAt, roundQuantity } from './habits';

function habit(p: Partial<Habit> & { schedule?: HabitSchedule; targets?: Record<string, number> } = {}): Habit {
  const { schedule, targets, ...rest } = p;
  return {
    id: 'h',
    name: 'Test',
    description: '',
    groupId: null,
    icon: 'circle',
    startDate: '2026-11-01',
    trackingType: 'binary',
    metrics: [],
    versions: [{ effectiveFrom: rest.startDate ?? '2026-11-01', schedule: schedule ?? { kind: 'daily' }, targets: targets ?? {}, completionMode: 'all' }],
    pauses: [],
    order: 0,
    archived: false,
    milestones: [],
    createdAt: 0,
    updatedAt: 0,
    ...rest,
  };
}
const log = (date: string, p: Partial<HabitLog> = {}, kind: 'day' | 'week' = 'day'): HabitLog => ({ id: logId('h', kind, date), habitId: 'h', kind, date, values: {}, updatedAt: 0, ...p });
const done = (date: string) => log(date, { completed: true });

describe('binary habits', () => {
  it('completion and undo', () => {
    const h = habit();
    expect(dayState(h, '2026-11-10', done('2026-11-10'), '2026-11-10')).toBe('done');
    expect(dayState(h, '2026-11-10', log('2026-11-10', { completed: false }), '2026-11-10')).toBe('open');
  });
  it('explicit failure and skip', () => {
    const h = habit();
    expect(dayState(h, '2026-11-10', log('2026-11-10', { outcome: 'failed' }), '2026-11-10')).toBe('failed');
    expect(dayState(h, '2026-11-10', log('2026-11-10', { outcome: 'skipped' }), '2026-11-10')).toBe('skipped');
  });
  it('distinguishes no entry, future, before start', () => {
    const h = habit();
    expect(dayState(h, '2026-11-09', undefined, '2026-11-10')).toBe('missed');
    expect(dayState(h, '2026-11-11', undefined, '2026-11-10')).toBe('future');
    expect(dayState(h, '2026-10-31', undefined, '2026-11-10')).toBe('inactive');
  });
});

describe('numeric habits', () => {
  const water = habit({ trackingType: 'numeric', metrics: [{ id: 'm', name: 'Wasser', kind: 'number', unit: 'l', step: 0.25, countsForCompletion: true }], targets: { m: 2.5 } });
  it('partial progress and decimal targets', () => {
    expect(dayState(water, '2026-11-10', log('2026-11-10', { values: { m: 1.25 } }), '2026-11-10')).toBe('partial');
    let v = 0;
    for (let i = 0; i < 10; i++) v = roundQuantity(v + 0.25);
    expect(v).toBe(2.5);
    expect(dayState(water, '2026-11-10', log('2026-11-10', { values: { m: v } }), '2026-11-10')).toBe('done');
  });
  it('values beyond target are kept', () => {
    const l = log('2026-11-10', { values: { m: 4 } });
    expect(measuredComplete(water, versionAt(water, '2026-11-10'), l)).toBe(true);
    expect(l.values.m).toBe(4);
  });
  it('partial progress on a closed day is missed', () => {
    expect(dayState(water, '2026-11-09', log('2026-11-09', { values: { m: 1 } }), '2026-11-10')).toBe('missed');
  });
  it('explicit done override does not alter measurements', () => {
    const l = log('2026-11-10', { values: { m: 1 }, outcome: 'done' });
    expect(dayState(water, '2026-11-10', l, '2026-11-10')).toBe('done');
    expect(l.values.m).toBe(1);
    delete l.outcome; // undo completion keeps the measurement
    expect(dayState(water, '2026-11-10', l, '2026-11-10')).toBe('partial');
  });
  it('multi-metric any/all', () => {
    const h = habit({ trackingType: 'numeric', metrics: [
      { id: 'a', name: 'Seiten', kind: 'number', countsForCompletion: true },
      { id: 'b', name: 'Minuten', kind: 'duration', countsForCompletion: true },
    ], targets: { a: 20, b: 1800 } });
    const l = log('2026-11-10', { values: { a: 25, b: 600 } });
    expect(measuredComplete(h, versionAt(h, '2026-11-10'), l)).toBe(false);
    h.versions[0]!.completionMode = 'any';
    expect(measuredComplete(h, versionAt(h, '2026-11-10'), l)).toBe(true);
  });
});

describe('duration timer', () => {
  it('reconstructs elapsed time from timestamps after reload', () => {
    const t0 = 1_000_000;
    const timer = { runningSince: t0, accumulatedMs: 60_000, metricId: 'm' };
    const persisted = JSON.parse(JSON.stringify(timer));
    expect(timerElapsedMs(persisted, t0 + 30_000)).toBe(90_000);
    expect(timerElapsedMs({ accumulatedMs: 5000 }, t0 + 999_999)).toBe(5000);
  });
});

describe('schedules', () => {
  it('selected weekdays: unscheduled days do not break streaks', () => {
    // Mon/Wed/Fri. 2026-11-02 is a Monday.
    const h = habit({ startDate: '2026-11-02', schedule: { kind: 'weekdays', days: [0, 2, 4] } });
    const logs = ['2026-11-02', '2026-11-04', '2026-11-06', '2026-11-09'].map(done);
    const s = computeStats(h, logs, '2026-11-10');
    expect(s.currentStreak).toBe(4);
    expect(s.completionRate).toBe(1);
  });
  it('every N days', () => {
    const h = habit({ startDate: '2026-11-01', schedule: { kind: 'everyN', n: 3 } });
    expect(dayState(h, '2026-11-04', undefined, '2026-11-10')).toBe('missed');
    expect(dayState(h, '2026-11-05', undefined, '2026-11-10')).toBe('unscheduled');
  });
  it('times per week counts days, not sessions', () => {
    const h = habit({ startDate: '2026-11-02', schedule: { kind: 'timesPerWeek', times: 3 } });
    const logs = [done('2026-11-02'), done('2026-11-03'), done('2026-11-04')];
    const p = evaluatePeriods(h, logs, '2026-11-12');
    expect(p[0]!.state).toBe('done');
    expect(p[1]!.state).toBe('open'); // current week, nothing yet: not failure
    const partialWeek = evaluatePeriods(h, [done('2026-11-02')], '2026-11-12');
    expect(partialWeek[0]!.state).toBe('missed'); // closed week below target
    // Unscheduled individual days are not failures
    expect(dayState(h, '2026-11-05', undefined, '2026-11-12')).toBe('none');
  });
  it('weekly cumulative target evaluates when week closes', () => {
    const h = habit({ startDate: '2026-11-02', trackingType: 'numeric', metrics: [{ id: 'km', name: 'km', kind: 'number', countsForCompletion: true }], schedule: { kind: 'weeklyTarget', metricId: 'km', target: 20 } });
    const logs = [log('2026-11-09', { values: { km: 8 } }), log('2026-11-10', { values: { km: 5 } })];
    const cur = evaluatePeriods(h, logs, '2026-11-11').at(-1)!;
    expect(cur.state).toBe('partial');
    expect(cur.progress).toEqual({ value: 13, required: 20, unit: 'amount' });
  });
});

describe('statistics semantics', () => {
  it('future never missed, start respected, current day provisional', () => {
    const h = habit({ startDate: '2026-11-08' });
    const s = computeStats(h, [done('2026-11-08'), done('2026-11-09')], '2026-11-10');
    expect(s.currentStreak).toBe(2); // today open does not break
    expect(s.closedEligible).toBe(2);
    expect(s.completionRate).toBe(1);
  });
  it('missed day breaks streak; longest kept', () => {
    const h = habit({ startDate: '2026-11-01' });
    const logs = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-05'].map(done);
    const s = computeStats(h, logs, '2026-11-06');
    expect(s.currentStreak).toBe(1);
    expect(s.longestStreak).toBe(3);
    expect(s.missed).toBe(1);
    expect(s.completionRate).toBe(4 / 5);
  });
  it('skipped periods excluded from denominator and do not break streaks', () => {
    const h = habit({ startDate: '2026-11-01' });
    const logs = [done('2026-11-01'), log('2026-11-02', { outcome: 'skipped' }), done('2026-11-03')];
    const s = computeStats(h, logs, '2026-11-04');
    expect(s.currentStreak).toBe(2);
    expect(s.skipped).toBe(1);
    expect(s.completionRate).toBe(1);
  });
  it('paused periods do not count', () => {
    const h = habit({ startDate: '2026-11-01', pauses: [{ id: 'p', from: '2026-11-02', to: '2026-11-05' }] });
    const s = computeStats(h, [done('2026-11-01'), done('2026-11-06')], '2026-11-07');
    expect(s.currentStreak).toBe(2);
    expect(s.closedEligible).toBe(2);
    expect(dayState(h, '2026-11-03', undefined, '2026-11-07')).toBe('paused');
  });
  it('no eligible history → not enough data', () => {
    const h = habit({ startDate: '2026-11-10' });
    expect(computeStats(h, [], '2026-11-10').completionRate).toBeNull();
  });
  it('schedule changes are effective-dated', () => {
    let h = habit({ startDate: '2026-11-01' });
    // From the 8th on, only Mondays (2026-11-09 is Monday).
    h = { ...h, versions: applyVersion(h.versions, { effectiveFrom: '2026-11-08', schedule: { kind: 'weekdays', days: [0] }, targets: {}, completionMode: 'all' }) };
    expect(dayState(h, '2026-11-03', undefined, '2026-11-12')).toBe('missed'); // still daily back then
    expect(dayState(h, '2026-11-10', undefined, '2026-11-12')).toBe('unscheduled');
    expect(versionAt(h, '2026-11-07').schedule.kind).toBe('daily');
  });
});

describe('relevance for daily checklists', () => {
  it('weekly schedules are relevant every active day, paused days are not', async () => {
    const { isRelevantOn } = await import('./habits');
    const h = habit({ startDate: '2026-11-02', schedule: { kind: 'timesPerWeek', times: 2 }, pauses: [{ id: 'p', from: '2026-11-05', to: '2026-11-05' }] });
    expect(isRelevantOn(h, '2026-11-04')).toBe(true);
    expect(isRelevantOn(h, '2026-11-05')).toBe(false);
    expect(isRelevantOn(h, '2026-11-01')).toBe(false);
    const w = habit({ startDate: '2026-11-02', schedule: { kind: 'weekdays', days: [0] } });
    expect(isRelevantOn(w, '2026-11-03')).toBe(false);
  });
});

describe('two-day rule', () => {
  const base: Habit = { id: 'h', name: 'x', description: '', groupId: null, icon: 'circle', startDate: '2026-11-01', trackingType: 'binary', metrics: [], versions: [{ effectiveFrom: '2026-11-01', schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' }], pauses: [], order: 0, archived: false, milestones: [], createdAt: 0, updatedAt: 0 };
  const log = (date: string, v: Partial<HabitLog>): HabitLog => ({ id: `h|day|${date}`, habitId: 'h', kind: 'day', date, values: {}, updatedAt: 0, ...v });
  // done 1–3, one miss on 4, done 5 → with the rule the streak survives the single miss
  const logs = [log('2026-11-01', { completed: true }), log('2026-11-02', { completed: true }), log('2026-11-03', { completed: true }), log('2026-11-04', { outcome: 'failed' }), log('2026-11-05', { completed: true })];
  it('without the rule a miss resets the streak', () => {
    expect(computeStats(base, logs, '2026-11-05').currentStreak).toBe(1);
  });
  it('with the rule one miss is tolerated, the grace flag shows it is pending', () => {
    expect(computeStats({ ...base, twoDayRule: true }, logs, '2026-11-05').currentStreak).toBe(4);
    const pending = computeStats({ ...base, twoDayRule: true }, logs.slice(0, 4), '2026-11-04');
    expect(pending).toMatchObject({ currentStreak: 3, graceActive: true });
  });
  it('two misses in a row break the streak even with the rule', () => {
    const two = [...logs.slice(0, 3), log('2026-11-04', { outcome: 'failed' }), log('2026-11-05', { outcome: 'failed' }), log('2026-11-06', { completed: true })];
    expect(computeStats({ ...base, twoDayRule: true }, two, '2026-11-06').currentStreak).toBe(1);
  });
});
