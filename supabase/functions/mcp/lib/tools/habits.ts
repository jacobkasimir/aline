import { z } from 'zod';
import type { FieldMap } from '../../../../../shared/sync/protocol.ts';
import { createOp, deleteOp, updateOp, type Entity } from '../ops.ts';
import { habitLogId, newHabit, type HabitToolInput } from '../records.ts';
import { ToolError } from '../store.ts';
import { need, opId, pushChange, required, str } from './common.ts';
import { defineTool } from './types.ts';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
const DATES = 'Dates are YYYY-MM-DD in the user\'s local time; the server does not know today\'s date, so ask or derive it from context.';

type Metric = { id: string; name: string; kind: string; unit?: string; countsForCompletion?: boolean };
const metricsOf = (h: Entity): Metric[] => (Array.isArray(h.data.metrics) ? (h.data.metrics as Metric[]) : []);
const valuesOf = (log: Entity | null): Record<string, number | string> => ((log?.data.values as Record<string, number | string> | undefined) ?? {});

/** The version in force on `day` (latest effectiveFrom <= day), as in src/domain/habits.ts versionAt. */
function versionAt(h: Entity, day: string): { targets: Record<string, number>; completionMode?: string } | undefined {
  const versions = (Array.isArray(h.data.versions) ? h.data.versions : []) as { effectiveFrom: string; targets?: Record<string, number>; completionMode?: string }[];
  let cur = versions[0];
  for (const v of versions) if (v.effectiveFrom <= day) cur = v;
  return cur && { targets: cur.targets ?? {}, completionMode: cur.completionMode };
}

/** Day completion as the app evaluates it (explicit outcome, check mark, or metric targets). */
function isComplete(h: Entity, log: Entity | null, day: string): boolean {
  if (!log) return false;
  const d = log.data;
  if (d.outcome === 'done') return true;
  if (d.outcome === 'failed' || d.outcome === 'skipped') return false;
  if (h.data.trackingType === 'binary') return d.completed === true;
  const values = valuesOf(log);
  const num = (id: string) => (typeof values[id] === 'number' ? (values[id] as number) : 0);
  const metrics = metricsOf(h).filter((m) => m.kind !== 'text');
  const version = versionAt(h, day);
  const gated = metrics.filter((m) => m.countsForCompletion && (version?.targets[m.id] ?? 0) > 0);
  if (gated.length === 0) return metrics[0] ? num(metrics[0].id) > 0 : false;
  const met = (m: Metric) => num(m.id) >= version!.targets[m.id]! - 1e-9;
  return version?.completionMode === 'any' ? gated.some(met) : gated.every(met);
}

/** Maps metric names (case-insensitive) or ids to ids and checks the values. */
function resolveValues(h: Entity, input: Record<string, number | string>): Record<string, number | string> {
  const metrics = metricsOf(h);
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(input)) {
    const m = metrics.find((x) => x.id === key) ?? metrics.find((x) => x.name.toLowerCase() === key.trim().toLowerCase());
    if (!m) {
      const known = metrics.map((x) => x.name).join(', ');
      throw new ToolError(`unknown metric "${key}" for habit ${h.id}${known ? ` (known: ${known})` : ' (this habit has no metrics; use completed)'}`);
    }
    if (m.kind === 'text') {
      if (typeof value !== 'string') throw new ToolError(`metric "${m.name}" takes text`);
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new ToolError(`metric "${m.name}" takes a number >= 0`);
    }
    out[m.id] = value;
  }
  return out;
}

const schedule = z.discriminatedUnion('type', [
  z.object({ type: z.literal('daily') }),
  z.object({ type: z.literal('weekdays'), days: z.array(z.number().int().min(0).max(6)).min(1) }),
  z.object({ type: z.literal('timesPerWeek'), times: z.number().int().min(1).max(7) }),
]);

export const habitTools = [
  defineTool({
    name: 'list_habits',
    title: 'List habits',
    description:
      'Lists habits with their state on one day: completed (as the app evaluates it), metric values keyed by metric name, and the note. Archived habits are left out unless includeArchived is true. ' + DATES,
    input: { date, includeArchived: z.boolean().default(false) },
    annotations: { readOnlyHint: true },
    async run(a, store) {
      const [habits, logs] = await Promise.all([store.list('habits'), store.list('habitLogs')]);
      const byId = new Map(logs.map((l) => [l.id, l]));
      return habits
        .filter((h) => a.includeArchived || h.data.archived !== true)
        .map((h) => {
          const log = byId.get(habitLogId(h.id, 'day', a.date)) ?? null;
          const metrics = metricsOf(h);
          const values: Record<string, number | string> = {};
          for (const [k, v] of Object.entries(valuesOf(log))) values[metrics.find((m) => m.id === k)?.name ?? k] = v;
          return {
            id: h.id, name: str(h.data.name), trackingType: str(h.data.trackingType), groupId: (h.data.groupId as string | null | undefined) ?? null,
            archived: h.data.archived === true, metrics: metrics.map((m) => ({ id: m.id, name: m.name, ...(m.unit ? { unit: m.unit } : {}) })),
            completed: isComplete(h, log, a.date), values, note: str(log?.data.note),
          };
        });
    },
  }),

  defineTool({
    name: 'log_habit',
    title: 'Log habit',
    description:
      'Records progress for one habit on one day. Check habits take `completed`; number/duration habits take `values` keyed by metric name or id (durations in seconds). ' +
      'Values are merged into the day\'s existing values, so only send the metrics you want to change. Unknown metrics fail; list_habits shows the metric names. `note` replaces the day\'s note (empty string removes it). ' + DATES,
    input: {
      habitId: z.string(),
      date,
      completed: z.boolean().optional(),
      values: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
      note: z.string().optional(),
    },
    async run(a, store) {
      const habit = await need(store, 'habits', a.habitId, 'habit');
      if (a.completed !== undefined && habit.data.trackingType !== 'binary') throw new ToolError('completed is only for check habits; log numbers with values');
      const values = a.values ? resolveValues(habit, a.values) : {};
      const id = habitLogId(a.habitId, 'day', a.date);
      const cur = await store.get('habitLogs', id);
      const now = store.now();
      if (!cur) {
        const record: FieldMap = { id, habitId: a.habitId, kind: 'day', date: a.date, values, updatedAt: now };
        if (a.completed !== undefined) record.completed = a.completed;
        if (a.note) record.note = a.note;
        await store.push([createOp('habitLogs', id, record, opId(store), now)]);
        return { id, created: true };
      }
      const patch: FieldMap = {};
      if (a.completed !== undefined) {
        patch.completed = a.completed;
        // As setBinary in the app: completing clears any outcome override, un-completing clears only "done".
        if (cur.data.outcome !== undefined && (a.completed || cur.data.outcome === 'done')) patch.outcome = undefined;
      }
      if (a.note !== undefined) patch.note = a.note || undefined;
      // Policy "map" merges per key on the server, comparing patch and base key by key. Send the merged map: keys
      // that do not change are equal to the base and skipped. (A partial map would delete the other keys, because
      // updateOp's base holds all current keys.)
      if (Object.keys(values).length > 0) patch.values = { ...valuesOf(cur), ...values };
      if (!updateOp('habitLogs', cur, patch, 'probe', 0)) return { id, created: false, changed: false };
      const op = updateOp('habitLogs', cur, { ...patch, updatedAt: now }, opId(store), now)!;
      return { id, created: false, ...(await pushChange(store, [op])) };
    },
  }),

  defineTool({
    name: 'create_habit',
    title: 'Create habit',
    description:
      'Creates a habit. kind "check" is done/not done; kind "number" tracks a quantity and needs `unit` (e.g. "pages", "minutes"), optionally with a daily `target`. ' +
      'schedule: {type:"daily"}, {type:"weekdays", days:[...]} or {type:"timesPerWeek", times:1-7}. Weekday numbers are 0 = Monday, 1 = Tuesday, 2 = Wednesday, 3 = Thursday, 4 = Friday, 5 = Saturday, 6 = Sunday (ISO weekday minus one, NOT the JavaScript Sunday-first numbering). ' +
      'Check get_overview first and reuse an existing habit instead of creating a duplicate. Returns the id. ' + DATES,
    input: {
      name: z.string(),
      description: z.string().optional(),
      groupId: z.string().optional(),
      icon: z.string().optional(),
      kind: z.enum(['check', 'number']),
      unit: z.string().optional(),
      target: z.number().positive().optional(),
      schedule,
      startDate: date,
    },
    async run(a, store) {
      const name = required(a.name, 'name');
      const unit = a.unit?.trim();
      if (a.kind === 'number' && !unit) throw new ToolError('kind "number" needs a unit');
      if (a.kind === 'check' && (unit || a.target !== undefined)) throw new ToolError('unit and target are only for kind "number"');
      if (a.groupId) await need(store, 'habitGroups', a.groupId, 'habit group');
      const s = a.schedule;
      let sched: Record<string, unknown>;
      if (s.type === 'weekdays') {
        const days = [...new Set(s.days)].sort((x, y) => x - y);
        sched = { kind: 'weekdays', days };
      } else if (s.type === 'timesPerWeek') sched = { kind: 'timesPerWeek', times: s.times };
      else sched = { kind: 'daily' };
      const input: HabitToolInput = {
        name, description: a.description, groupId: a.groupId, icon: a.icon, startDate: a.startDate,
        trackingType: a.kind === 'check' ? 'binary' : 'numeric', unit, target: a.target, schedule: sched,
      };
      const now = store.now();
      const id = store.newId();
      await store.push([createOp('habits', id, newHabit(input, { id, now }), opId(store), now)]);
      return { id };
    },
  }),

  defineTool({
    name: 'update_habit',
    title: 'Update habit',
    description: 'Renames a habit, changes its description or group (groupId null removes the group), or archives/unarchives it. Schedule and metrics can not be changed from here.',
    input: { id: z.string(), name: z.string().optional(), description: z.string().optional(), groupId: z.string().nullable().optional(), archived: z.boolean().optional() },
    async run(a, store) {
      const cur = await need(store, 'habits', a.id, 'habit');
      if (a.groupId) await need(store, 'habitGroups', a.groupId, 'habit group');
      const patch: FieldMap = {};
      if (a.name !== undefined) patch.name = required(a.name, 'name');
      if (a.description !== undefined) patch.description = a.description;
      if (a.groupId !== undefined) patch.groupId = a.groupId;
      if (a.archived !== undefined) patch.archived = a.archived;
      if (!updateOp('habits', cur, patch, 'probe', 0)) return { id: a.id, changed: false };
      const now = store.now();
      return { id: a.id, ...(await pushChange(store, [updateOp('habits', cur, { ...patch, updatedAt: now }, opId(store), now)!])) };
    },
  }),

  defineTool({
    name: 'delete_habit',
    title: 'Delete habit',
    description: 'Deletes a habit together with ALL its logs (the whole history), its links and its reminders. The user can not undo this from Claude. Prefer update_habit with archived true when unsure.',
    input: { id: z.string() },
    annotations: { destructiveHint: true },
    async run({ id }, store) {
      const cur = await need(store, 'habits', id, 'habit');
      const key = `habit:${id}`;
      const now = store.now();
      const [logs, links, reminders] = await Promise.all([store.list('habitLogs'), store.list('links'), store.list('reminders')]);
      // The habit itself is deleted last: if a chunk is rejected, it stays visible and the delete can be retried.
      const ops = [
        ...logs.filter((l) => l.data.habitId === id).map((l) => deleteOp('habitLogs', l, opId(store), now)),
        ...links.filter((l) => l.data.fromKey === key || l.data.toKey === key).map((l) => deleteOp('links', l, opId(store), now)),
        ...reminders.filter((r) => r.data.sourceType === 'habit' && r.data.sourceId === id).map((r) => deleteOp('reminders', r, opId(store), now)),
        deleteOp('habits', cur, opId(store), now),
      ];
      await store.push(ops);
      return { id, deleted: true, removedLogs: ops.filter((o) => o.table === 'habitLogs').length, removedLinks: ops.filter((o) => o.table === 'links').length };
    },
  }),
];
