import { beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '../../supabase/functions/mcp/lib/store.ts';
import { updateOp } from '../../supabase/functions/mcp/lib/ops.ts';
import { linkTools } from '../../supabase/functions/mcp/lib/tools/links.ts';
import { noteTools } from '../../supabase/functions/mcp/lib/tools/notes.ts';
import { taskTools } from '../../supabase/functions/mcp/lib/tools/tasks.ts';
import { createEnv, type Env } from './helpers';

const tools = [...noteTools, ...taskTools, ...linkTools];
let env: Env;
beforeEach(async () => {
  env = await createEnv(tools);
}, 60_000);

const task = (id: string, extra: Record<string, unknown> = {}) =>
  env.seed('tasks', id, { title: `T ${id}`, description: '', status: 'open', priority: 'medium', projectId: null, tags: [], checklist: [], order: 1, ...extra });
const ids = (r: unknown) => (r as { id: string }[]).map((x) => x.id);

describe('create_task', () => {
  it('defaults and inbox', async () => {
    const { id } = (await env.call('create_task', { title: ' Einkaufen ' })) as { id: string };
    const d = (await env.store.get('tasks', id))!.data;
    expect(d).toMatchObject({ title: 'Einkaufen', status: 'open', priority: 'medium', projectId: null, tags: [], checklist: [], description: '' });
    expect(ids(await env.call('list_tasks', { projectId: 'inbox' }))).toEqual([id]);
  });

  it('checklist strings become items; due time needs a date', async () => {
    const { id } = (await env.call('create_task', { title: 'X', checklist: ['a', 'b'], dueDate: '2026-12-08', dueTime: '09:30', priority: 'high', tags: ['t'] })) as { id: string };
    const d = (await env.store.get('tasks', id))!.data;
    expect(d.checklist).toEqual([
      { id: expect.any(String), text: 'a', done: false },
      { id: expect.any(String), text: 'b', done: false },
    ]);
    const cl = d.checklist as { id: string }[];
    expect(cl[0]!.id).not.toBe(cl[1]!.id);
    expect(d).toMatchObject({ dueDate: '2026-12-08', dueTime: '09:30', priority: 'high', tags: ['t'] });
    await expect(env.call('create_task', { title: 'X', dueDate: '08.12.2026' })).rejects.toThrow();
  });

  it('unknown project fails', async () => {
    await expect(env.call('create_task', { title: 'X', projectId: 'nope' })).rejects.toThrow(ToolError);
    await expect(env.call('create_task', { title: 'X', projectId: 'nope' })).rejects.toThrow('project not found: nope');
  });
});

describe('update_task', () => {
  it('complete and reopen', async () => {
    await task('t1');
    await env.call('update_task', { id: 't1', status: 'done' });
    const done = (await env.store.get('tasks', 't1'))!.data;
    expect(done.status).toBe('done');
    expect(typeof done.completedAt).toBe('number');
    await env.call('update_task', { id: 't1', status: 'open' });
    const open = (await env.store.get('tasks', 't1'))!.data;
    expect(open.status).toBe('open');
    expect(open).not.toHaveProperty('completedAt');
  });

  it('clears dueDate with null (and the time with it)', async () => {
    await task('t1', { dueDate: '2026-12-08', dueTime: '09:00' });
    await env.call('update_task', { id: 't1', dueDate: null });
    const d = (await env.store.get('tasks', 't1'))!.data;
    expect(d).not.toHaveProperty('dueDate');
    expect(d).not.toHaveProperty('dueTime');
    await task('t2', { dueDate: '2026-12-08', dueTime: '09:00' });
    await env.call('update_task', { id: 't2', dueTime: null });
    const e = (await env.store.get('tasks', 't2'))!.data;
    expect(e.dueDate).toBe('2026-12-08');
    expect(e).not.toHaveProperty('dueTime');
  });

  it('moves between project and inbox, validates the project', async () => {
    await env.seed('projects', 'p1', { name: 'P', order: 1, archived: false });
    await task('t1');
    await env.call('update_task', { id: 't1', projectId: 'p1' });
    expect((await env.store.get('tasks', 't1'))!.data.projectId).toBe('p1');
    await env.call('update_task', { id: 't1', projectId: null });
    expect((await env.store.get('tasks', 't1'))!.data.projectId).toBeNull();
    await expect(env.call('update_task', { id: 't1', projectId: 'zz' })).rejects.toThrow('project not found: zz');
    await expect(env.call('update_task', { id: 'zz', title: 'x' })).rejects.toThrow('task not found: zz');
  });

  it('detaches occurrences of a series when content changes, not on status', async () => {
    await task('o1', { seriesId: 's1', occurrenceDate: '2026-12-08', occurrenceKey: 's1|2026-12-08' });
    await env.call('update_task', { id: 'o1', status: 'done' });
    expect((await env.store.get('tasks', 'o1'))!.data).not.toHaveProperty('detached');
    await env.call('update_task', { id: 'o1', title: 'Anders' });
    expect((await env.store.get('tasks', 'o1'))!.data).toMatchObject({ title: 'Anders', detached: true });
  });

  it('reports no change', async () => {
    await task('t1', { title: 'Same' });
    expect(await env.call('update_task', { id: 't1', title: 'Same' })).toEqual({ id: 't1', changed: false });
  });
});

describe('list_tasks', () => {
  it('due range and order', async () => {
    await task('a', { title: 'A', dueDate: '2026-12-07', order: 1 });
    await task('b', { title: 'B', order: 2 });
    await task('c', { title: 'C', dueDate: '2026-12-05', order: 3 });
    expect(ids(await env.call('list_tasks', { dueTo: '2026-12-07' }))).toEqual(['c', 'a']);
    expect(ids(await env.call('list_tasks', {}))).toEqual(['c', 'a', 'b']);
    expect(ids(await env.call('list_tasks', { dueFrom: '2026-12-06' }))).toEqual(['a']);
  });

  it('status, project, query and limit', async () => {
    await task('a', { title: 'Müller anrufen', projectId: 'p1' });
    await task('b', { title: 'Fertig', status: 'done', completedAt: 5 });
    await task('c', { title: 'Beschreibung', description: 'wegen MÜLLER' });
    expect(ids(await env.call('list_tasks', {}))).toEqual(['a', 'c']);
    expect(ids(await env.call('list_tasks', { status: 'done' }))).toEqual(['b']);
    expect(ids(await env.call('list_tasks', { status: 'all' })).sort()).toEqual(['a', 'b', 'c']);
    expect(ids(await env.call('list_tasks', { projectId: 'p1' }))).toEqual(['a']);
    expect(ids(await env.call('list_tasks', { query: 'müller' }))).toEqual(['a', 'c']);
    expect(await env.call('list_tasks', { limit: 1 })).toHaveLength(1);
    await expect(env.call('list_tasks', { limit: 201 })).rejects.toThrow();
  });
});

describe('get_task / delete_task', () => {
  it('returns the task with titled links', async () => {
    await task('t1');
    await env.seed('notes', 'n1', { title: 'Notiz', folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {} });
    await env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' } });
    const r = (await env.call('get_task', { id: 't1' })) as { title: string; links: unknown[] };
    expect(r.links).toEqual([{ direction: 'incoming', type: 'note', id: 'n1', title: 'Notiz' }]);
    await expect(env.call('get_task', { id: 'zz' })).rejects.toThrow('task not found: zz');
  });

  it('deletes links and reminders; an occurrence becomes a series exception', async () => {
    await env.seed('taskSeries', 's1', { title: 'S', exceptions: [], active: true });
    await task('o1', { seriesId: 's1', occurrenceDate: '2026-12-08', occurrenceKey: 's1|2026-12-08' });
    await task('o2');
    await env.seed('links', 'l1', { fromKey: 'task:o1', toKey: 'note:n', from: { type: 'task', id: 'o1' }, to: { type: 'note', id: 'n' } });
    await env.seed('links', 'l2', { fromKey: 'task:o2', toKey: 'note:n', from: { type: 'task', id: 'o2' }, to: { type: 'note', id: 'n' } });
    await env.seed('reminders', 'r1', { title: 'R', sourceType: 'task', sourceId: 'o1' });
    expect(await env.call('delete_task', { id: 'o1' })).toMatchObject({ deleted: true, removedLinks: 1 });
    expect(await env.store.get('tasks', 'o1')).toBeNull();
    expect(await env.store.get('links', 'l1')).toBeNull();
    expect(await env.store.get('links', 'l2')).not.toBeNull();
    expect(await env.store.get('reminders', 'r1')).toBeNull();
    expect((await env.store.get('taskSeries', 's1'))!.data.exceptions).toEqual(['2026-12-08']);
    await expect(env.call('delete_task', { id: 'o1' })).rejects.toThrow('task not found: o1');
  });
});

describe('projects', () => {
  it('create, rename, archive', async () => {
    const { id } = (await env.call('create_project', { name: ' Haus ' })) as { id: string };
    expect((await env.store.get('projects', id))!.data).toMatchObject({ name: 'Haus', archived: false });
    await env.call('update_project', { id, name: 'Garten', archived: true });
    expect((await env.store.get('projects', id))!.data).toMatchObject({ name: 'Garten', archived: true });
    await expect(env.call('update_project', { id: 'zz', name: 'x' })).rejects.toThrow('project not found: zz');
  });
});

describe('links', () => {
  it('link_items is idempotent and checks existence', async () => {
    await env.seed('notes', 'n1', { title: 'N', folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {} });
    await task('t1');
    const a = (await env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' } })) as { id: string };
    const b = (await env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' } })) as { id: string };
    expect(b.id).toBe(a.id);
    expect((await env.store.list('links')).length).toBe(1);
    expect((await env.store.get('links', a.id))!.data).toMatchObject({ fromKey: 'note:n1', toKey: 'task:t1' });
    await expect(env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 'zz' } })).rejects.toThrow('task not found: zz');
    await expect(env.call('link_items', { from: { type: 'habit', id: 'zz' }, to: { type: 'task', id: 't1' } })).rejects.toThrow('habit not found: zz');
    await expect(env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'note', id: 'n1' } })).rejects.toThrow(ToolError);
    await expect(env.call('link_items', { from: { type: 'transaction', id: 'x' }, to: { type: 'task', id: 't1' } })).rejects.toThrow();
  });

  it('unlink_items removes a link', async () => {
    await env.seed('notes', 'n1', { title: 'N', folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {} });
    await task('t1');
    const { id } = (await env.call('link_items', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' } })) as { id: string };
    expect(await env.call('unlink_items', { id })).toEqual({ id, deleted: true });
    expect(await env.store.get('links', id)).toBeNull();
    await expect(env.call('unlink_items', { id })).rejects.toThrow(`link not found: ${id}`);
  });

  it('application scenario: note, task, link, get_note shows the task title', async () => {
    const n = (await env.call('create_note', { title: 'Bewerbung Müller' })) as { id: string };
    const t = (await env.call('create_task', { title: 'Unterlagen schicken', dueDate: '2026-12-10' })) as { id: string };
    await env.call('link_items', { from: { type: 'note', id: n.id }, to: { type: 'task', id: t.id } });
    const r = (await env.call('get_note', { id: n.id })) as { links: unknown[] };
    expect(r.links).toEqual([{ direction: 'outgoing', type: 'task', id: t.id, title: 'Unterlagen schicken' }]);
  });
});

describe('blank names', () => {
  it('whitespace-only titles and names fail with a ToolError', async () => {
    await expect(env.call('create_task', { title: '   ' })).rejects.toThrow(new ToolError('title must not be empty'));
    await expect(env.call('create_project', { name: ' ' })).rejects.toThrow(new ToolError('name must not be empty'));
    await expect(env.call('create_note_folder', { name: '\t' })).rejects.toThrow(new ToolError('name must not be empty'));
    await task('t1');
    await expect(env.call('update_task', { id: 't1', title: '  ' })).rejects.toThrow(new ToolError('title must not be empty'));
    const { id } = (await env.call('create_project', { name: 'P' })) as { id: string };
    await expect(env.call('update_project', { id, name: ' ' })).rejects.toThrow(new ToolError('name must not be empty'));
    expect(await env.store.list('tasks')).toHaveLength(1);
  });
});

describe('conflicts', () => {
  it('update_task reports a conflict with an app edit made in between', async () => {
    await task('t1', { title: 'Alt' });
    const push = env.store.push.bind(env.store);
    env.store.push = async (ops) => {
      const before = (await env.store.get('tasks', 't1'))!;
      await env.appPush([updateOp('tasks', before, { title: 'App', updatedAt: 50 }, 'app-edit-0001', 50)!]);
      return push(ops);
    };
    const res = (await env.call('update_task', { id: 't1', title: 'Claude' })) as Record<string, unknown>;
    expect(res).toMatchObject({ id: 't1', changed: true, conflict: true });
    expect(String(res.hint)).toContain('Konflikte');
    expect((await env.row('tasks', 't1'))!.data.title).toBe('App');
  });

  it('a clean update has no conflict flag', async () => {
    await task('t1');
    expect(await env.call('update_task', { id: 't1', title: 'Neu' })).toEqual({ id: 't1', changed: true });
  });
});

describe('delete order', () => {
  it('delete_task sends the task delete last', async () => {
    await task('t1');
    await env.seed('notes', 'n1', { title: 'N', folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {} });
    await env.seed('links', 'l1', { from: { type: 'note', id: 'n1' }, to: { type: 'task', id: 't1' }, fromKey: 'note:n1', toKey: 'task:t1', createdAt: 1 });
    const sent: string[] = [];
    const push = env.store.push.bind(env.store);
    env.store.push = async (ops) => (sent.push(...ops.map((o) => `${o.table}:${o.kind}`)), push(ops));
    await env.call('delete_task', { id: 't1' });
    expect(sent).toEqual(['links:delete', 'tasks:delete']);
  });
});
