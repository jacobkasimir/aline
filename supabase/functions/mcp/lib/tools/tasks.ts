import { z } from 'zod';
import type { FieldMap } from '../../../../../shared/sync/protocol.ts';
import { createOp, deleteOp, updateOp } from '../ops.ts';
import { newProject, newTask } from '../records.ts';
import { ToolError } from '../store.ts';
import { matches } from '../text.ts';
import { linksOf, need, opId, pushChange, required, str } from './common.ts';
import { defineTool } from './types.ts';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
const priority = z.enum(['low', 'medium', 'high', 'urgent']);
const TAG_NOTE = 'Dates are YYYY-MM-DD and times HH:MM in the user\'s local time; the server does not know today\'s date, so ask or derive it from context.';

const summary = (e: { id: string; data: FieldMap }) => ({
  id: e.id, title: str(e.data.title), status: e.data.status, priority: e.data.priority,
  dueDate: e.data.dueDate ?? null, dueTime: e.data.dueTime ?? null, projectId: (e.data.projectId as string | null | undefined) ?? null,
  tags: e.data.tags ?? [],
});

export const taskTools = [
  defineTool({
    name: 'list_tasks',
    title: 'List tasks',
    description:
      'Lists tasks, open ones by default, sorted by due date (undated last), then by manual order. projectId "inbox" selects tasks without a project. `query` searches title and description. ' + TAG_NOTE,
    input: {
      status: z.enum(['open', 'done', 'all']).default('open'),
      projectId: z.string().optional(),
      dueFrom: date.optional(),
      dueTo: date.optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    },
    annotations: { readOnlyHint: true },
    async run(a, store) {
      const hits = (await store.list('tasks')).filter((t) => {
        const d = t.data;
        if (a.status !== 'all' && d.status !== a.status) return false;
        if (a.projectId !== undefined) {
          const p = (d.projectId as string | null | undefined) ?? null;
          if (a.projectId === 'inbox' ? p !== null : p !== a.projectId) return false;
        }
        const due = typeof d.dueDate === 'string' ? d.dueDate : null;
        if ((a.dueFrom || a.dueTo) && !due) return false;
        if (a.dueFrom && due! < a.dueFrom) return false;
        if (a.dueTo && due! > a.dueTo) return false;
        return !a.query || matches([str(d.title), str(d.description)], a.query);
      });
      const dueKey = (d: FieldMap) => (typeof d.dueDate === 'string' ? d.dueDate : '￿');
      hits.sort((x, y) => dueKey(x.data).localeCompare(dueKey(y.data)) || Number(x.data.order ?? 0) - Number(y.data.order ?? 0));
      return hits.slice(0, a.limit).map(summary);
    },
  }),

  defineTool({
    name: 'get_task',
    title: 'Get task',
    description: 'Returns one task in full (description, checklist, tags, project, dates) plus the items it is linked with, including their titles.',
    input: { id: z.string() },
    annotations: { readOnlyHint: true },
    async run({ id }, store) {
      const t = await need(store, 'tasks', id, 'task');
      return { ...t.data, id, links: await linksOf(store, 'task', id) };
    },
  }),

  defineTool({
    name: 'create_task',
    title: 'Create task',
    description:
      'Creates a task. Without projectId it lands in the inbox; take project ids from get_overview. `checklist` is a list of item texts. Returns the id. ' + TAG_NOTE,
    input: {
      title: z.string().min(1),
      description: z.string().optional(),
      priority: priority.optional(),
      dueDate: date.optional(),
      dueTime: time.optional(),
      projectId: z.string().optional(),
      tags: z.array(z.string()).optional(),
      checklist: z.array(z.string().min(1)).optional(),
    },
    async run(a, store) {
      const title = required(a.title, 'title');
      if (a.projectId) await need(store, 'projects', a.projectId, 'project');
      if (a.dueTime && !a.dueDate) throw new ToolError('dueTime needs a dueDate');
      const now = store.now();
      const id = store.newId();
      const record = newTask(
        { ...a, title, checklist: a.checklist?.map((text) => ({ id: store.newId(), text, done: false })) },
        { id, now },
      );
      await store.push([createOp('tasks', id, record, opId(store), now)]);
      return { id };
    },
  }),

  defineTool({
    name: 'update_task',
    title: 'Update task',
    description:
      'Changes fields of a task. status "done" completes it, "open" reopens it. dueDate or dueTime null removes it (removing the date also removes the time); projectId null moves it to the inbox. ' + TAG_NOTE,
    input: {
      id: z.string(),
      title: z.string().min(1).optional(),
      description: z.string().optional(),
      priority: priority.optional(),
      dueDate: date.nullable().optional(),
      dueTime: time.nullable().optional(),
      projectId: z.string().nullable().optional(),
      tags: z.array(z.string()).optional(),
      status: z.enum(['open', 'done']).optional(),
    },
    async run(a, store) {
      const title = a.title === undefined ? undefined : required(a.title, 'title');
      const cur = await need(store, 'tasks', a.id, 'task');
      if (a.projectId) await need(store, 'projects', a.projectId, 'project');
      const patch: FieldMap = {};
      if (title !== undefined) patch.title = title.slice(0, 500);
      if (a.description !== undefined) patch.description = a.description;
      if (a.priority !== undefined) patch.priority = a.priority;
      if (a.projectId !== undefined) patch.projectId = a.projectId;
      if (a.tags !== undefined) patch.tags = a.tags;
      if (a.dueDate !== undefined) patch.dueDate = a.dueDate ?? undefined;
      if (a.dueTime !== undefined) patch.dueTime = a.dueTime ?? undefined;
      const nextDate = a.dueDate === undefined ? cur.data.dueDate : a.dueDate;
      if (!nextDate) {
        if (a.dueTime) throw new ToolError('dueTime needs a dueDate');
        patch.dueTime = undefined;
      }
      const now = store.now();
      if (a.status === 'done' && cur.data.status !== 'done') {
        patch.status = 'done';
        patch.completedAt = now;
      } else if (a.status === 'open' && cur.data.status !== 'open') {
        patch.status = 'open';
        patch.completedAt = undefined;
      }
      // As in the app: editing a single occurrence of a series detaches it from later series edits.
      if (cur.data.seriesId && (a.title !== undefined || a.description !== undefined || a.priority !== undefined || a.dueDate !== undefined)) patch.detached = true;
      if (!updateOp('tasks', cur, patch, 'probe', 0)) return { id: a.id, changed: false };
      const op = updateOp('tasks', cur, { ...patch, updatedAt: now }, opId(store), now)!;
      return { id: a.id, ...(await pushChange(store, [op])) };
    },
  }),

  defineTool({
    name: 'delete_task',
    title: 'Delete task',
    description:
      'Deletes a task together with its links and reminders. A deleted occurrence of a recurring task is not generated again. The user can not undo this from Claude. Prefer update_task with status "done" when unsure.',
    input: { id: z.string() },
    annotations: { destructiveHint: true },
    async run({ id }, store) {
      const cur = await need(store, 'tasks', id, 'task');
      const key = `task:${id}`;
      const now = store.now();
      const [links, reminders] = await Promise.all([store.list('links'), store.list('reminders')]);
      // The task itself is deleted last: if a chunk is rejected, it stays visible and the delete can be retried.
      const ops = [
        ...links.filter((l) => l.data.fromKey === key || l.data.toKey === key).map((l) => deleteOp('links', l, opId(store), now)),
        ...reminders.filter((r) => r.data.sourceType === 'task' && r.data.sourceId === id).map((r) => deleteOp('reminders', r, opId(store), now)),
      ];
      const occurrence = cur.data.occurrenceDate;
      if (typeof cur.data.seriesId === 'string' && typeof occurrence === 'string') {
        const series = await store.get('taskSeries', cur.data.seriesId);
        const exceptions = Array.isArray(series?.data.exceptions) ? (series!.data.exceptions as string[]) : [];
        if (series && !exceptions.includes(occurrence)) {
          ops.push(updateOp('taskSeries', series, { exceptions: [...exceptions, occurrence], updatedAt: now }, opId(store), now)!);
        }
      }
      ops.push(deleteOp('tasks', cur, opId(store), now));
      await store.push(ops);
      return { id, deleted: true, removedLinks: ops.filter((o) => o.table === 'links').length };
    },
  }),

  defineTool({
    name: 'create_project',
    title: 'Create project',
    description: 'Creates a task project. Check get_overview first and reuse an existing project instead of creating a duplicate. Returns the id.',
    input: { name: z.string().min(1) },
    async run(a, store) {
      const name = required(a.name, 'name');
      const now = store.now();
      const id = store.newId();
      await store.push([createOp('projects', id, newProject(name, { id, now }), opId(store), now)]);
      return { id };
    },
  }),

  defineTool({
    name: 'update_project',
    title: 'Update project',
    description: 'Renames a project or archives/unarchives it. Archived projects disappear from get_overview; their tasks stay.',
    input: { id: z.string(), name: z.string().min(1).optional(), archived: z.boolean().optional() },
    async run(a, store) {
      const name = a.name === undefined ? undefined : required(a.name, 'name');
      const cur = await need(store, 'projects', a.id, 'project');
      const patch: FieldMap = {};
      if (name !== undefined) patch.name = name;
      if (a.archived !== undefined) patch.archived = a.archived;
      if (!updateOp('projects', cur, patch, 'probe', 0)) return { id: a.id, changed: false };
      const now = store.now();
      return { id: a.id, ...(await pushChange(store, [updateOp('projects', cur, { ...patch, updatedAt: now }, opId(store), now)!])) };
    },
  }),
];
