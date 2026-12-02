import { db, now } from '../db';
import type { Habit, HabitLoop, HabitGroup, HabitLog, HabitMetric, HabitOutcome, HabitPause, HabitVersion, TrackingType } from '../types';
import { applyVersion, logId, roundQuantity } from '../../domain/habits';
import { uuid } from '../../domain/ids';
import type { DateKey } from '../../domain/dates';
import { deleteLinksFor } from './links';

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export async function createGroup(name: string, parentId: string | null): Promise<HabitGroup> {
  const ts = now();
  const g: HabitGroup = { id: uuid(), name: name.trim() || 'Gruppe', parentId, order: ts, collapsed: false, archived: false, createdAt: ts, updatedAt: ts };
  await db.habitGroups.add(g);
  return g;
}

export async function updateGroup(id: string, patch: Partial<HabitGroup>): Promise<void> {
  await db.habitGroups.update(id, { ...patch, updatedAt: now() });
}

/** True if `candidateParent` is `id` itself or one of its descendants. */
export function wouldCycle(groups: { id: string; parentId: string | null }[], id: string, candidateParent: string | null): boolean {
  let cur = candidateParent;
  const byId = new Map(groups.map((g) => [g.id, g]));
  const seen = new Set<string>();
  while (cur) {
    if (cur === id || seen.has(cur)) return true;
    seen.add(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return false;
}

export async function moveGroup(id: string, parentId: string | null): Promise<void> {
  await db.transaction('rw', db.habitGroups, async () => {
    const all = await db.habitGroups.toArray();
    if (wouldCycle(all, id, parentId)) throw new Error('Eine Gruppe kann nicht in sich selbst verschoben werden.');
    await db.habitGroups.update(id, { parentId, order: now(), updatedAt: now() });
  });
}

/** Swap order with a sibling (keyboard-accessible reordering). */
export async function reorderSibling<T extends { id: string; order: number }>(table: 'habitGroups' | 'habits' | 'noteFolders', items: T[], id: string, dir: -1 | 1): Promise<void> {
  const sorted = [...items].sort((a, b) => a.order - b.order);
  const i = sorted.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= sorted.length) return;
  const a = sorted[i]!;
  const b = sorted[j]!;
  const t = db[table] as unknown as { update: (id: string, p: object) => Promise<number> };
  await db.transaction('rw', db[table], async () => {
    await t.update(a.id, { order: b.order === a.order ? b.order - 1 : b.order });
    await t.update(b.id, { order: a.order });
  });
}

/**
 * Deletes a group. Its habits and subgroups move to the parent group (or top
 * level) — they are never deleted implicitly.
 */
export async function deleteGroup(id: string): Promise<void> {
  await db.transaction('rw', db.habitGroups, db.habits, async () => {
    const g = await db.habitGroups.get(id);
    if (!g) return;
    await db.habits.where('groupId').equals(id).modify({ groupId: g.parentId });
    await db.habitGroups.where('parentId').equals(id).modify({ parentId: g.parentId });
    await db.habitGroups.delete(id);
  });
}

// ---------------------------------------------------------------------------
// Habits
// ---------------------------------------------------------------------------

export interface HabitInput {
  twoDayRule?: boolean;
  loop?: HabitLoop;
  name: string;
  description?: string;
  groupId: string | null;
  icon: string;
  color?: string;
  startDate: DateKey;
  endDate?: DateKey;
  preferredTime?: string;
  trackingType: TrackingType;
  metrics: HabitMetric[];
  version: Omit<HabitVersion, 'effectiveFrom'>;
}

export async function createHabit(input: HabitInput): Promise<Habit> {
  const ts = now();
  const h: Habit = {
    id: uuid(),
    name: input.name.trim() || 'Gewohnheit',
    description: input.description ?? '',
    groupId: input.groupId,
    icon: input.icon,
    ...(input.color ? { color: input.color } : {}),
    startDate: input.startDate,
    ...(input.endDate ? { endDate: input.endDate } : {}),
    ...(input.preferredTime ? { preferredTime: input.preferredTime } : {}),
    trackingType: input.trackingType,
    metrics: input.metrics,
    versions: [{ ...input.version, effectiveFrom: input.startDate }],
    pauses: [],
    order: ts,
    archived: false,
    milestones: [],
    ...(input.twoDayRule ? { twoDayRule: true } : {}),
    ...(input.loop ? { loop: input.loop } : {}),
    createdAt: ts,
    updatedAt: ts,
  };
  await db.habits.add(h);
  return h;
}

export async function updateHabit(id: string, patch: Partial<Habit>): Promise<void> {
  await db.transaction('rw', db.habits, async () => {
    const h = await db.habits.get(id);
    if (!h) throw new Error('Gewohnheit nicht gefunden');
    const next = { ...h, ...patch, id, updatedAt: now() };
    if (!patch.endDate && 'endDate' in patch) delete next.endDate;
    if (!patch.preferredTime && 'preferredTime' in patch) delete next.preferredTime;
    // Keep the first version starting at the habit start.
    if (next.versions[0] && next.versions[0].effectiveFrom > next.startDate) next.versions[0] = { ...next.versions[0], effectiveFrom: next.startDate };
    await db.habits.put(next);
  });
}

/** Changes schedule/targets from a date on, preserving earlier history expectations. */
export async function changeHabitConfig(id: string, version: HabitVersion, applyToAllHistory: boolean): Promise<void> {
  await db.transaction('rw', db.habits, async () => {
    const h = await db.habits.get(id);
    if (!h) return;
    const versions = applyToAllHistory ? [{ ...version, effectiveFrom: h.startDate }] : applyVersion(h.versions, version.effectiveFrom <= h.startDate ? { ...version, effectiveFrom: h.startDate } : version);
    await db.habits.update(id, { versions, updatedAt: now() });
  });
}

export async function addPause(id: string, from: DateKey, to: DateKey): Promise<void> {
  await db.transaction('rw', db.habits, async () => {
    const h = await db.habits.get(id);
    if (!h) return;
    const p: HabitPause = { id: uuid(), from: from <= to ? from : to, to: from <= to ? to : from };
    await db.habits.update(id, { pauses: [...h.pauses, p].sort((a, b) => (a.from < b.from ? -1 : 1)), updatedAt: now() });
  });
}

export async function removePause(id: string, pauseId: string): Promise<void> {
  await db.transaction('rw', db.habits, async () => {
    const h = await db.habits.get(id);
    if (h) await db.habits.update(id, { pauses: h.pauses.filter((p) => p.id !== pauseId), updatedAt: now() });
  });
}

export async function deleteHabit(id: string): Promise<{ habit: Habit; logs: HabitLog[] } | undefined> {
  return db.transaction('rw', [db.habits, db.habitLogs, db.links, db.reminders], async () => {
    const habit = await db.habits.get(id);
    if (!habit) return undefined;
    const logs = await db.habitLogs.where('habitId').equals(id).toArray();
    await db.habitLogs.where('habitId').equals(id).delete();
    await db.reminders.where('[sourceType+sourceId]').equals(['habit', id]).delete();
    await deleteLinksFor({ type: 'habit', id });
    await db.habits.delete(id);
    return { habit, logs };
  });
}

export async function restoreHabit(snapshot: { habit: Habit; logs: HabitLog[] }): Promise<void> {
  await db.transaction('rw', db.habits, db.habitLogs, async () => {
    await db.habits.put(snapshot.habit);
    await db.habitLogs.bulkPut(snapshot.logs);
  });
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

function emptyLog(habitId: string, kind: 'day' | 'week', date: DateKey): HabitLog {
  return { id: logId(habitId, kind, date), habitId, kind, date, values: {}, updatedAt: now() };
}

/** Read-modify-write a log atomically. Removes logs that end up empty. */
export async function modifyLog(habitId: string, date: DateKey, fn: (log: HabitLog) => void, kind: 'day' | 'week' = 'day'): Promise<HabitLog | undefined> {
  return db.transaction('rw', db.habitLogs, async () => {
    const id = logId(habitId, kind, date);
    const log = structuredClone((await db.habitLogs.get(id)) ?? emptyLog(habitId, kind, date));
    fn(log);
    log.updatedAt = now();
    const empty = !log.completed && !log.outcome && !log.note && !log.timer && Object.keys(log.values).length === 0;
    if (empty) {
      await db.habitLogs.delete(id);
      return undefined;
    }
    await db.habitLogs.put(log);
    return log;
  });
}

export const setBinary = (habitId: string, date: DateKey, completed: boolean) =>
  modifyLog(habitId, date, (l) => {
    if (completed) l.completed = true;
    else delete l.completed;
    if (l.outcome === 'done' || (completed && l.outcome)) delete l.outcome;
  });

/** Sets an explicit outcome override (or clears it). Measurements are untouched. */
export const setOutcome = (habitId: string, date: DateKey, outcome: HabitOutcome | null, kind: 'day' | 'week' = 'day') =>
  modifyLog(
    habitId,
    date,
    (l) => {
      if (outcome) l.outcome = outcome;
      else delete l.outcome;
    },
    kind,
  );

export type DayStatus = 'done' | 'inProgress' | 'failed' | 'skipped';

/**
 * One-tap day status (Geschafft / In Arbeit / Nicht geschafft), or null to reset.
 * Binary habits record completion as a measurement; metric habits as an explicit outcome.
 * Measurements (amounts, timers, notes) are never touched.
 */
export const setDayStatus = (habit: Pick<Habit, 'id' | 'trackingType'>, date: DateKey, status: DayStatus | null) =>
  modifyLog(habit.id, date, (l) => {
    if (habit.trackingType === 'binary') {
      if (status === 'done') l.completed = true;
      else delete l.completed;
    }
    if (status === null || (status === 'done' && habit.trackingType === 'binary')) delete l.outcome;
    else l.outcome = status;
  });

/** "Leeren": removes status and measurements of the day; a comment is kept (as in Habo). */
export const clearDay = (habitId: string, date: DateKey) =>
  modifyLog(habitId, date, (l) => {
    delete l.completed;
    delete l.outcome;
    delete l.timer;
    l.values = {};
  });

export const setMetricValue = (habitId: string, date: DateKey, metricId: string, value: number | string | null) =>
  modifyLog(habitId, date, (l) => {
    if (value === null || value === '' || (typeof value === 'number' && !Number.isFinite(value))) delete l.values[metricId];
    else l.values[metricId] = typeof value === 'number' ? roundQuantity(Math.max(0, value)) : value;
  });

export const incrementMetric = (habitId: string, date: DateKey, metricId: string, delta: number) =>
  modifyLog(habitId, date, (l) => {
    const cur = typeof l.values[metricId] === 'number' ? (l.values[metricId] as number) : 0;
    const next = roundQuantity(Math.max(0, cur + delta));
    if (next === 0) delete l.values[metricId];
    else l.values[metricId] = next;
  });

export const setLogNote = (habitId: string, date: DateKey, note: string) =>
  modifyLog(habitId, date, (l) => {
    if (note.trim()) l.note = note;
    else delete l.note;
  });

// Timer: state persisted as timestamps so elapsed time survives reloads/backgrounding.
export const startTimer = (habitId: string, date: DateKey, metricId: string) =>
  modifyLog(habitId, date, (l) => {
    const t = l.timer ?? { accumulatedMs: 0, metricId };
    if (!t.runningSince) t.runningSince = now();
    l.timer = t;
  });

export const pauseTimer = (habitId: string, date: DateKey) =>
  modifyLog(habitId, date, (l) => {
    if (!l.timer?.runningSince) return;
    l.timer = { ...l.timer, accumulatedMs: l.timer.accumulatedMs + Math.max(0, now() - l.timer.runningSince), runningSince: undefined };
    delete l.timer.runningSince;
  });

/** Stops the timer and adds the elapsed seconds to the duration metric. */
export const stopTimer = (habitId: string, date: DateKey) =>
  modifyLog(habitId, date, (l) => {
    if (!l.timer) return;
    const total = l.timer.accumulatedMs + (l.timer.runningSince ? Math.max(0, now() - l.timer.runningSince) : 0);
    const seconds = Math.round(total / 1000);
    const cur = typeof l.values[l.timer.metricId] === 'number' ? (l.values[l.timer.metricId] as number) : 0;
    if (seconds > 0) l.values[l.timer.metricId] = cur + seconds;
    delete l.timer;
  });

export const discardTimer = (habitId: string, date: DateKey) =>
  modifyLog(habitId, date, (l) => {
    delete l.timer;
  });
