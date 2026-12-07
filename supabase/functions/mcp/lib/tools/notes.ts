import { z } from 'zod';
import type { FieldMap } from '../../../../../shared/sync/protocol.ts';
import { createOp, deleteOp, updateOp, type Entity } from '../ops.ts';
import { newNote, newNoteFolder } from '../records.ts';
import { ToolError, type Store } from '../store.ts';
import { matches, norm, snippet } from '../text.ts';
import { defineTool, SEARCH_FIRST } from './types.ts';

const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
const propertyValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]);
const properties = z.record(propertyValue);
const opId = (store: Store) => `mcp-${store.newId()}`;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

async function need(store: Store, table: 'notes' | 'noteFolders' | 'noteTemplates', id: string, what: string): Promise<Entity> {
  const e = await store.get(table, id);
  if (!e) throw new ToolError(`${what} not found: ${id}`);
  return e;
}

type Vars = { title: string; date?: string; time?: string };

/** Template variables as in the app ({{title}}, {{date}}, {{time}}). The Function never guesses "today": date and time come from the caller. */
function applyVars(text: string, vars: Vars): string {
  return text.replace(/\{\{\s*(title|date|time)\s*\}\}/g, (_m, k: 'title' | 'date' | 'time') => {
    const v = vars[k];
    if (v === undefined) throw new ToolError(`this template uses {{${k}}}: pass ${k === 'date' ? "today's date as `date` (YYYY-MM-DD)" : 'the current time as `time` (HH:MM)'} in the user's local time`);
    return v;
  });
}

/** Mirrors fromTemplate in src/db/services/notes.ts. */
function fromTemplate(t: Entity, vars: Vars): { body: string; properties: FieldMap } {
  const props: FieldMap = {};
  for (const [k, v] of Object.entries((t.data.properties as FieldMap | undefined) ?? {})) {
    props[k] = typeof v === 'string' ? applyVars(v, vars) : Array.isArray(v) ? [...v] : v;
  }
  return { body: applyVars(str(t.data.body), vars), properties: props };
}

const withoutNulls = (p: Record<string, unknown>): FieldMap => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null)) as FieldMap;

export const noteTools = [
  defineTool({
    name: 'search_notes',
    title: 'Search notes',
    description:
      'Finds notes by words in title, body or tags (case and umlaut insensitive, all words must occur), optionally within a folder or with a tag. Returns id, title, folderId, tags, updatedAt and a snippet, newest first. ' + SEARCH_FIRST,
    input: {
      query: z.string().optional(),
      folderId: z.string().optional(),
      tag: z.string().optional(),
      includeArchived: z.boolean().default(false),
      limit: z.number().int().min(1).max(50).default(20),
    },
    annotations: { readOnlyHint: true },
    async run(a, store) {
      const tag = a.tag ? norm(a.tag) : null;
      const hits = (await store.list('notes')).filter((n) => {
        const d = n.data;
        if (!a.includeArchived && d.archived === true) return false;
        if (a.folderId && d.folderId !== a.folderId) return false;
        if (tag && !strings(d.tags).some((t) => norm(t) === tag)) return false;
        return !a.query || matches([str(d.title), str(d.body), strings(d.tags).join(' ')], a.query);
      });
      hits.sort((x, y) => Number(y.data.updatedAt ?? 0) - Number(x.data.updatedAt ?? 0));
      return hits.slice(0, a.limit).map((n) => ({
        id: n.id, title: str(n.data.title), folderId: (n.data.folderId as string | null | undefined) ?? null, tags: strings(n.data.tags),
        updatedAt: n.data.updatedAt, snippet: snippet(str(n.data.body), a.query ?? ''),
      }));
    },
  }),

  defineTool({
    name: 'get_note',
    title: 'Get note',
    description: 'Returns one note in full (body, properties, tags, folder) plus the items it is linked with, including their titles. ' + SEARCH_FIRST,
    input: { id: z.string() },
    annotations: { readOnlyHint: true },
    async run({ id }, store) {
      const note = await need(store, 'notes', id, 'note');
      const key = `note:${id}`;
      const [links, notes, tasks] = await Promise.all([store.list('links'), store.list('notes'), store.list('tasks')]);
      const titles = new Map<string, string>();
      for (const n of notes) titles.set(`note:${n.id}`, str(n.data.title));
      for (const t of tasks) titles.set(`task:${t.id}`, str(t.data.title));
      const out = links.flatMap((l) => {
        const outgoing = l.data.fromKey === key;
        if (!outgoing && l.data.toKey !== key) return [];
        const other = (outgoing ? l.data.to : l.data.from) as { type: string; id: string } | undefined;
        return other ? [{ direction: outgoing ? 'outgoing' : 'incoming', type: other.type, id: other.id, title: titles.get(`${other.type}:${other.id}`) ?? null }] : [];
      });
      return { ...note.data, id, links: out };
    },
  }),

  defineTool({
    name: 'create_note',
    title: 'Create note',
    description:
      'Creates a note. Without a body, the template (templateId, or the default template of the folder) provides body and properties. If the template contains {{date}} or {{time}}, pass `date` (YYYY-MM-DD) and `time` (HH:MM) in the user\'s local time; the server does not know the user\'s date. Returns the id. ' + SEARCH_FIRST,
    input: {
      title: z.string().min(1),
      body: z.string().optional(),
      folderId: z.string().optional(),
      templateId: z.string().optional(),
      tags: z.array(z.string()).optional(),
      properties: properties.optional(),
      color: z.enum(COLORS).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    },
    async run(a, store) {
      const folder = a.folderId ? await need(store, 'noteFolders', a.folderId, 'note folder') : null;
      const template = a.templateId
        ? await need(store, 'noteTemplates', a.templateId, 'note template')
        : a.body === undefined && typeof folder?.data.defaultTemplateId === 'string'
          ? await store.get('noteTemplates', folder.data.defaultTemplateId) // a dangling folder default is ignored, like in the app
          : null;
      const now = store.now();
      const id = store.newId();
      const fromT = template && a.body === undefined ? fromTemplate(template, { title: a.title, date: a.date, time: a.time }) : null;
      const record = newNote(
        {
          title: a.title, folderId: a.folderId ?? null, tags: a.tags,
          body: a.body ?? fromT?.body,
          properties: { ...fromT?.properties, ...withoutNulls(a.properties ?? {}) },
        },
        { id, now },
      );
      if (fromT && template) record.templateId = template.id;
      if (a.color) record.color = a.color;
      await store.push([createOp('notes', id, record, opId(store), now)]);
      return { id };
    },
  }),

  defineTool({
    name: 'update_note',
    title: 'Update note',
    description:
      'Changes fields of a note. `body` replaces the text; `append` adds a paragraph at the end of the current text (use one of them, not both). `properties` is merged per key, null removes a key. ' + SEARCH_FIRST,
    input: {
      id: z.string(),
      title: z.string().optional(),
      body: z.string().optional(),
      append: z.string().optional(),
      tags: z.array(z.string()).optional(),
      properties: properties.optional(),
      folderId: z.string().nullable().optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
      color: z.enum(COLORS).nullable().optional(),
    },
    async run(a, store) {
      if (a.body !== undefined && a.append !== undefined) throw new ToolError('use either body or append, not both');
      const cur = await need(store, 'notes', a.id, 'note');
      if (a.folderId) await need(store, 'noteFolders', a.folderId, 'note folder');
      const patch: FieldMap = {};
      if (a.title !== undefined) patch.title = a.title.slice(0, 500);
      if (a.body !== undefined) patch.body = a.body;
      if (a.append !== undefined) {
        const body = str(cur.data.body);
        patch.body = body ? `${body}\n\n${a.append}` : a.append;
      }
      if (a.tags !== undefined) patch.tags = a.tags;
      if (a.folderId !== undefined) patch.folderId = a.folderId;
      if (a.pinned !== undefined) patch.pinned = a.pinned;
      if (a.archived !== undefined) patch.archived = a.archived;
      if (a.color !== undefined) patch.color = a.color ?? undefined;
      if (a.properties !== undefined) {
        const merged: FieldMap = { ...((cur.data.properties as FieldMap | undefined) ?? {}) };
        for (const [k, v] of Object.entries(a.properties)) {
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        patch.properties = merged;
      }
      if (!updateOp('notes', cur, patch, 'probe', 0)) return { id: a.id, changed: false };
      const now = store.now();
      const op = updateOp('notes', cur, { ...patch, updatedAt: now }, opId(store), now)!;
      await store.push([op]);
      return { id: a.id, changed: true };
    },
  }),

  defineTool({
    name: 'delete_note',
    title: 'Delete note',
    description: 'Deletes a note together with its links and reminders. The user can not undo this from Claude. Prefer update_note with archived=true when unsure.',
    input: { id: z.string() },
    annotations: { destructiveHint: true },
    async run({ id }, store) {
      const cur = await need(store, 'notes', id, 'note');
      const key = `note:${id}`;
      const now = store.now();
      const [links, reminders] = await Promise.all([store.list('links'), store.list('reminders')]);
      const ops = [
        deleteOp('notes', cur, opId(store), now),
        ...links.filter((l) => l.data.fromKey === key || l.data.toKey === key).map((l) => deleteOp('links', l, opId(store), now)),
        ...reminders.filter((r) => r.data.sourceType === 'note' && r.data.sourceId === id).map((r) => deleteOp('reminders', r, opId(store), now)),
      ];
      await store.push(ops);
      return { id, deleted: true, removedLinks: ops.filter((o) => o.table === 'links').length };
    },
  }),

  defineTool({
    name: 'create_note_folder',
    title: 'Create note folder',
    description: 'Creates a folder for notes, at the top level or inside parentId. Check get_overview first and reuse an existing folder instead of creating a duplicate.',
    input: { name: z.string().min(1), parentId: z.string().optional() },
    async run(a, store) {
      if (a.parentId) await need(store, 'noteFolders', a.parentId, 'note folder');
      const now = store.now();
      const id = store.newId();
      await store.push([createOp('noteFolders', id, newNoteFolder(a.name, a.parentId ?? null, { id, now }), opId(store), now)]);
      return { id };
    },
  }),
];
