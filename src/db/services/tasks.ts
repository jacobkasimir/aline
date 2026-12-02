import { db, now } from '../db';
import type { ChecklistItem, Priority, Task, TaskProject, TaskSeries } from '../types';
import { addDays, type DateKey, type WallTime } from '../../domain/dates';
import { normalizeRule, occurrenceKey, occurrencesBetween, type RecurrenceRule } from '../../domain/recurrence';
import { stableId, uuid } from '../../domain/ids';
import { deleteLinksFor } from './links';
import { cascadeRename, refreshLinksForTitle } from './notes';

export interface TaskInput {
  title: string;
  description?: string;
  priority?: Priority;
  dueDate?: DateKey;
  dueTime?: WallTime;
  projectId?: string | null;
  tags?: string[];
  checklist?: ChecklistItem[];
}

/** How far ahead recurring occurrences are materialized. */
export const SERIES_HORIZON_DAYS = 35;
/** Maximum number of past occurrences created when catching up after a long absence. */
export const SERIES_CATCHUP_LIMIT = 60;

function cleanTitle(t: string): string {
  return t.trim().slice(0, 500);
}

export async function createTask(input: TaskInput): Promise<Task> {
  const title = cleanTitle(input.title);
  if (!title) throw new Error('Titel fehlt');
  const ts = now();
  const task: Task = {
    id: uuid(),
    title,
    description: input.description ?? '',
    status: 'open',
    priority: input.priority ?? 'medium',
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.dueDate && input.dueTime ? { dueTime: input.dueTime } : {}),
    projectId: input.projectId ?? null,
    tags: input.tags ?? [],
    checklist: input.checklist ?? [],
    order: ts,
    createdAt: ts,
    updatedAt: ts,
  };
  await db.tasks.add(task);
  await refreshLinksForTitle(task.title);
  return task;
}

export async function updateTask(id: string, patch: Partial<Task>): Promise<void> {
  let renamed: { from: string; to: string } | null = null;
  await db.transaction('rw', db.tasks, async () => {
    const t = await db.tasks.get(id);
    if (!t) throw new Error('Aufgabe nicht gefunden');
    const next: Task = { ...t, ...patch, id, updatedAt: now() };
    if (patch.title !== undefined) next.title = cleanTitle(patch.title) || t.title;
    if (!next.dueDate) {
      delete next.dueDate;
      delete next.dueTime;
    }
    if (!next.dueTime) delete next.dueTime;
    if (t.seriesId && (patch.title !== undefined || patch.description !== undefined || patch.priority !== undefined || patch.dueDate !== undefined)) next.detached = true;
    await db.tasks.put(next);
    if (next.title !== t.title) renamed = { from: t.title, to: next.title };
  });
  // Keep `[[Task title]]` links in notes pointing at the task, as Obsidian does for renamed files.
  if (renamed) {
    const r = renamed as { from: string; to: string };
    await cascadeRename(r.from, r.to, { type: 'task', id });
    await refreshLinksForTitle(r.to);
  }
}

export async function setTaskStatus(id: string, done: boolean): Promise<void> {
  await db.tasks.update(id, done ? { status: 'done', completedAt: now(), updatedAt: now() } : { status: 'open', completedAt: undefined, updatedAt: now() });
}

/** Deletes tasks and returns snapshots for undo. Recurring occurrences are recorded as exceptions. */
export async function deleteTasks(ids: string[]): Promise<Task[]> {
  return db.transaction('rw', [db.tasks, db.taskSeries, db.links, db.reminders, db.days], async () => {
    const tasks = (await db.tasks.bulkGet(ids)).filter((t): t is Task => !!t);
    for (const t of tasks) {
      if (t.seriesId && t.occurrenceDate) {
        const s = await db.taskSeries.get(t.seriesId);
        if (s && !s.exceptions.includes(t.occurrenceDate)) await db.taskSeries.update(s.id, { exceptions: [...s.exceptions, t.occurrenceDate] });
      }
      await deleteLinksFor({ type: 'task', id: t.id });
      await db.reminders.where('[sourceType+sourceId]').equals(['task', t.id]).delete();
    }
    await db.tasks.bulkDelete(tasks.map((t) => t.id));
    return tasks;
  });
}

export async function restoreTasks(tasks: Task[]): Promise<void> {
  await db.transaction('rw', db.tasks, db.taskSeries, async () => {
    for (const t of tasks) {
      if (t.seriesId && t.occurrenceDate) {
        const s = await db.taskSeries.get(t.seriesId);
        if (s) await db.taskSeries.update(s.id, { exceptions: s.exceptions.filter((d) => d !== t.occurrenceDate) });
      }
    }
    await db.tasks.bulkPut(tasks);
  });
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export async function createProject(name: string): Promise<TaskProject> {
  const ts = now();
  const p: TaskProject = { id: uuid(), name: name.trim() || 'Projekt', order: ts, archived: false, createdAt: ts, updatedAt: ts };
  await db.projects.add(p);
  return p;
}

export async function updateProject(id: string, patch: Partial<TaskProject>): Promise<void> {
  await db.projects.update(id, { ...patch, updatedAt: now() });
}

export async function moveProject(id: string, dir: -1 | 1): Promise<void> {
  await db.transaction('rw', db.projects, async () => {
    const all = (await db.projects.orderBy('order').toArray()).filter((p) => !p.archived);
    const i = all.findIndex((p) => p.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= all.length) return;
    const a = all[i]!;
    const b = all[j]!;
    await db.projects.update(a.id, { order: b.order });
    await db.projects.update(b.id, { order: a.order });
  });
}

/**
 * Deletes a project. Contained tasks and series are either moved (to another
 * project or the inbox = null) or deleted — never silently.
 */
export async function deleteProject(id: string, policy: { kind: 'move'; to: string | null } | { kind: 'delete' }): Promise<void> {
  await db.transaction('rw', [db.projects, db.tasks, db.taskSeries, db.links, db.reminders, db.days], async () => {
    const tasks = await db.tasks.where('projectId').equals(id).toArray();
    const series = (await db.taskSeries.toArray()).filter((s) => s.projectId === id);
    if (policy.kind === 'move') {
      await db.tasks.bulkPut(tasks.map((t) => ({ ...t, projectId: policy.to, updatedAt: now() })));
      await db.taskSeries.bulkPut(series.map((s) => ({ ...s, projectId: policy.to, updatedAt: now() })));
    } else {
      await deleteTasks(tasks.map((t) => t.id));
      await db.taskSeries.bulkDelete(series.map((s) => s.id));
    }
    await db.projects.delete(id);
  });
}

// ---------------------------------------------------------------------------
// Recurring series
// ---------------------------------------------------------------------------

export async function createSeries(input: TaskInput & { rule: RecurrenceRule; anchorDate: DateKey }, today: DateKey): Promise<TaskSeries> {
  const ts = now();
  const s: TaskSeries = {
    id: uuid(),
    title: cleanTitle(input.title),
    description: input.description ?? '',
    priority: input.priority ?? 'medium',
    ...(input.dueTime ? { dueTime: input.dueTime } : {}),
    projectId: input.projectId ?? null,
    tags: input.tags ?? [],
    checklist: input.checklist ?? [],
    rule: normalizeRule(input.rule),
    anchorDate: input.anchorDate,
    exceptions: [],
    active: true,
    createdAt: ts,
    updatedAt: ts,
  };
  await db.taskSeries.add(s);
  await generateSeriesOccurrences(today, s.id);
  return s;
}

function occurrenceFromSeries(s: TaskSeries, date: DateKey, ts: number): Task {
  // Deterministic: the same occurrence generated on two devices is the same record.
  return {
    id: stableId('occ', s.id, date),
    title: s.title,
    description: s.description,
    status: 'open',
    priority: s.priority,
    dueDate: date,
    ...(s.dueTime ? { dueTime: s.dueTime } : {}),
    projectId: s.projectId,
    tags: [...s.tags],
    checklist: s.checklist.map((c) => ({ ...c, id: stableId('chk', c.id, date), done: false })),
    order: Date.parse(`${date}T00:00:00Z`),
    seriesId: s.id,
    occurrenceDate: date,
    occurrenceKey: occurrenceKey(s.id, date),
    createdAt: ts,
    updatedAt: ts,
  };
}

/**
 * Materializes occurrences up to today + horizon. Idempotent: the unique
 * occurrenceKey index plus an existence check inside a single read-write
 * transaction prevents duplicates across reloads and tabs.
 */
export async function generateSeriesOccurrences(today: DateKey, onlyId?: string): Promise<number> {
  const horizon = addDays(today, SERIES_HORIZON_DAYS);
  let created = 0;
  await db.transaction('rw', db.taskSeries, db.tasks, async () => {
    const series = onlyId ? [await db.taskSeries.get(onlyId)].filter((s): s is TaskSeries => !!s) : await db.taskSeries.toArray();
    for (const s of series) {
      if (!s.active) continue;
      const from = s.generatedThrough ? addDays(s.generatedThrough, 1) : s.anchorDate;
      if (from > horizon) continue;
      let dates = occurrencesBetween(s.rule, s.anchorDate, from, horizon, 5000).filter((d) => !s.exceptions.includes(d));
      const past = dates.filter((d) => d < today);
      if (past.length > SERIES_CATCHUP_LIMIT) dates = [...past.slice(-SERIES_CATCHUP_LIMIT), ...dates.filter((d) => d >= today)];
      const ts = now();
      for (const d of dates) {
        const key = occurrenceKey(s.id, d);
        if (await db.tasks.where('occurrenceKey').equals(key).count()) continue;
        await db.tasks.add(occurrenceFromSeries(s, d, ts));
        created++;
      }
      await db.taskSeries.update(s.id, { generatedThrough: horizon });
    }
  });
  return created;
}

/**
 * Edits "this and future occurrences": ends the old series before `fromDate`,
 * removes its untouched open occurrences from that date on, and starts a new
 * series anchored at `fromDate` with the new settings.
 */
export async function editSeriesFrom(seriesId: string, fromDate: DateKey, patch: Partial<TaskInput> & { rule?: RecurrenceRule }, today: DateKey): Promise<TaskSeries> {
  const created = await db.transaction('rw', db.taskSeries, db.tasks, async () => {
    const old = await db.taskSeries.get(seriesId);
    if (!old) throw new Error('Serie nicht gefunden');
    const future = (await db.tasks.where('seriesId').equals(seriesId).toArray()).filter((t) => t.occurrenceDate && t.occurrenceDate >= fromDate && t.status === 'open' && !t.detached);
    await db.tasks.bulkDelete(future.map((t) => t.id));
    const until = addDays(fromDate, -1);
    await db.taskSeries.update(seriesId, { rule: { ...old.rule, until }, updatedAt: now(), active: until >= old.anchorDate });
    const ts = now();
    // Keep the original month-day anchor when only the time window shifts.
    const s: TaskSeries = {
      ...old,
      id: uuid(),
      title: patch.title !== undefined ? cleanTitle(patch.title) || old.title : old.title,
      description: patch.description ?? old.description,
      priority: patch.priority ?? old.priority,
      projectId: patch.projectId !== undefined ? patch.projectId : old.projectId,
      tags: patch.tags ?? old.tags,
      checklist: patch.checklist ?? old.checklist,
      rule: normalizeRule({ ...(patch.rule ?? old.rule), until: patch.rule?.until ?? old.rule.until }),
      anchorDate: fromDate,
      exceptions: old.exceptions.filter((d) => d >= fromDate),
      generatedThrough: undefined,
      active: true,
      createdAt: ts,
      updatedAt: ts,
    };
    if (patch.dueTime !== undefined) {
      if (patch.dueTime) s.dueTime = patch.dueTime;
      else delete s.dueTime;
    }
    // Remaining (completed or detached) occurrences on/after fromDate keep their dates as exceptions of the new series.
    const kept = (await db.tasks.where('seriesId').equals(seriesId).toArray()).filter((t) => t.occurrenceDate && t.occurrenceDate >= fromDate);
    s.exceptions = [...new Set([...s.exceptions, ...kept.map((t) => t.occurrenceDate!)])];
    await db.taskSeries.add(s);
    return s;
  });
  await generateSeriesOccurrences(today, created.id);
  return created;
}

export async function stopSeries(seriesId: string, deleteOpenFuture: boolean, today: DateKey): Promise<void> {
  await db.transaction('rw', db.taskSeries, db.tasks, async () => {
    await db.taskSeries.update(seriesId, { active: false, updatedAt: now() });
    if (deleteOpenFuture) {
      const future = (await db.tasks.where('seriesId').equals(seriesId).toArray()).filter((t) => t.status === 'open' && (t.occurrenceDate ?? '') > today);
      await db.tasks.bulkDelete(future.map((t) => t.id));
    }
  });
}

export function allTags(tasks: { tags: string[] }[]): string[] {
  return [...new Set(tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b, 'de'));
}
