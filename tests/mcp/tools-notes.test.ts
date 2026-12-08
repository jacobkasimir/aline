import { beforeEach, describe, expect, it } from 'vitest';
import { updateOp } from '../../supabase/functions/mcp/lib/ops.ts';
import { ToolError } from '../../supabase/functions/mcp/lib/store.ts';
import { noteTools } from '../../supabase/functions/mcp/lib/tools/notes.ts';
import { overviewTools } from '../../supabase/functions/mcp/lib/tools/overview.ts';
import { SEARCH_FIRST } from '../../supabase/functions/mcp/lib/tools/types.ts';
import { matches, norm, snippet } from '../../supabase/functions/mcp/lib/text.ts';
import { createEnv, type Env } from './helpers';

const tools = [...overviewTools, ...noteTools];
let env: Env;
beforeEach(async () => {
  env = await createEnv(tools);
}, 60_000);

const note = (id: string, extra: Record<string, unknown> = {}) =>
  env.seed('notes', id, { title: `N ${id}`, folderId: null, tags: [], pinned: false, favorite: false, archived: false, body: '', properties: {}, ...extra });

describe('text helpers', () => {
  it('norm and matches ignore case and compose umlauts', () => {
    expect(norm('MÜLLER')).toBe(norm('müller'));
    expect(matches(['Bewerbung bei Müller GmbH'], 'GMBH bewerbung')).toBe(true);
    expect(matches(['abc'], 'abc xyz')).toBe(false);
    expect(matches(['abc'], '  ')).toBe(true);
  });
  it('snippet centres on the first hit and stays short', () => {
    const body = 'x '.repeat(200) + 'Zielwort ' + 'y '.repeat(200);
    const s = snippet(body, 'zielwort', 80);
    expect(s).toContain('Zielwort');
    expect(s.length).toBeLessThanOrEqual(82);
    expect(snippet('kurz', 'q')).toBe('kurz');
  });
});

describe('descriptions', () => {
  it('note tools tell Claude to search first', () => {
    for (const n of ['search_notes', 'get_note', 'create_note', 'update_note']) expect(tools.find((t) => t.name === n)!.description).toContain(SEARCH_FIRST);
  });
});

describe('get_overview', () => {
  it('hides finance amounts and archived items', async () => {
    await env.seed('categories', 'c1', { name: 'Lebensmittel', kind: 'expense', order: 1, archived: false, amountMinor: 999 });
    await env.seed('categories', 'c2', { name: 'Alt', kind: 'expense', order: 2, archived: true });
    await env.seed('transactions', 'tx1', { title: 'Brot', amountMinor: 12345, currency: 'EUR' });
    await env.seed('projects', 'p1', { name: 'P', archived: false });
    await env.seed('projects', 'p2', { name: 'Weg', archived: true });
    await env.seed('noteFolders', 'f1', { name: 'F', parentId: null, archived: false, defaultTemplateId: 't1' });
    await env.seed('noteFolders', 'f2', { name: 'Alt', parentId: null, archived: true });
    await env.seed('noteTemplates', 't1', { name: 'Bewerbung', title: '', body: '', properties: { status: 'offen', firma: '' } });
    await env.seed('habitGroups', 'g1', { name: 'Morgens' });
    await env.seed('habits', 'h1', { name: 'Laufen', trackingType: 'binary', archived: false });
    const o = (await env.call('get_overview')) as Record<string, unknown>;
    expect(o.financeCategories).toEqual([{ id: 'c1', name: 'Lebensmittel', kind: 'expense' }]);
    expect(JSON.stringify(o)).not.toContain('amountMinor');
    expect(JSON.stringify(o)).not.toContain('12345');
    expect(o.projects).toEqual([{ id: 'p1', name: 'P' }]);
    expect(o.noteFolders).toEqual([{ id: 'f1', name: 'F', parentId: null, defaultTemplateId: 't1' }]);
    expect(o.noteTemplates).toEqual([{ id: 't1', name: 'Bewerbung', propertyNames: expect.arrayContaining(['status', 'firma']) }]);
    expect(o.habitGroups).toEqual([{ id: 'g1', name: 'Morgens' }]);
    expect(o.habits).toEqual([{ id: 'h1', name: 'Laufen', trackingType: 'binary', archived: false }]);
    expect(o.currency).toBe('EUR');
  });

  it('reads currency, top tags and reminders', async () => {
    await env.seed('settings', 'app', { currency: 'CHF' });
    await note('a', { tags: ['x', 'y'] });
    await note('b', { tags: ['x'] });
    await env.seed('tasks', 't', { title: 'T', tags: ['x', 'z'] });
    await env.seed('reminders', 'r1', { title: 'Anrufen', sourceType: 'standalone', date: '2026-12-08', time: '09:00', status: 'active' });
    const o = (await env.call('get_overview')) as { currency: string; topTags: string[]; reminders: { id: string; title: string }[] };
    expect(o.currency).toBe('CHF');
    expect(o.topTags).toEqual(['x', 'y', 'z']);
    expect(o.reminders).toMatchObject([{ id: 'r1', title: 'Anrufen' }]);
  });

  it('limits topTags to 30', async () => {
    await note('a', { tags: Array.from({ length: 40 }, (_, i) => `t${i}`) });
    expect(((await env.call('get_overview')) as { topTags: string[] }).topTags).toHaveLength(30);
  });
});

describe('search_notes', () => {
  it('is case and umlaut insensitive', async () => {
    await note('a', { title: 'Bewerbung bei Müller GmbH' });
    await note('b', { title: 'Einkauf' });
    const r = (await env.call('search_notes', { query: 'bewerbung müller' })) as { id: string }[];
    expect(r.map((x) => x.id)).toEqual(['a']);
    expect((await env.call('search_notes', { query: 'MÜLLER' }) as unknown[]).length).toBe(1);
  });

  it('excludes deleted and archived by default', async () => {
    await note('a', { title: 'Alpha' });
    await note('b', { title: 'Beta', archived: true });
    await note('c', { title: 'Gamma' });
    await env.call('delete_note', { id: 'c' });
    const ids = async (args = {}) => ((await env.call('search_notes', args)) as { id: string }[]).map((x) => x.id).sort();
    expect(await ids()).toEqual(['a']);
    expect(await ids({ includeArchived: true })).toEqual(['a', 'b']);
  });

  it('filters by folder and tag, sorts by updatedAt and limits', async () => {
    await note('a', { folderId: 'f', tags: ['Job'], updatedAt: 5, body: 'hallo welt' });
    await note('b', { folderId: 'f', tags: ['job'], updatedAt: 9 });
    await note('c', { folderId: null, tags: ['job'], updatedAt: 7 });
    const r = (await env.call('search_notes', { folderId: 'f', tag: 'JOB' })) as { id: string; snippet: string }[];
    expect(r.map((x) => x.id)).toEqual(['b', 'a']);
    expect(r[1]!.snippet).toBe('hallo welt');
    expect(await env.call('search_notes', { tag: 'job', limit: 1 })).toHaveLength(1);
    await expect(env.call('search_notes', { limit: 51 })).rejects.toThrow();
  });
});

describe('create_note', () => {
  it('uses the default template of the folder', async () => {
    await env.seed('noteTemplates', 't1', { name: 'Bewerbung', title: '', body: '## Firma\n', properties: { status: 'offen' } });
    await env.seed('noteFolders', 'f1', { name: 'Bewerbungen', parentId: null, archived: false, defaultTemplateId: 't1' });
    const { id } = (await env.call('create_note', { title: 'Müller', folderId: 'f1' })) as { id: string };
    const e = await env.store.get('notes', id);
    expect(e?.data).toMatchObject({ title: 'Müller', folderId: 'f1', body: '## Firma\n', properties: { status: 'offen' }, templateId: 't1', archived: false });
  });

  it('fills template variables and lets explicit properties win', async () => {
    await env.seed('noteTemplates', 't1', { name: 'T', title: '', body: '# {{title}} {{ date }} {{time}}', properties: { status: 'offen', stand: '{{title}}' } });
    const { id } = (await env.call('create_note', { title: 'Abc', templateId: 't1', date: '2026-12-07', time: '08:05', properties: { status: 'neu' } })) as { id: string };
    const d = (await env.store.get('notes', id))!.data;
    expect(d.body).toBe('# Abc 2026-12-07 08:05');
    expect(d.properties).toEqual({ status: 'neu', stand: 'Abc' });
  });

  it('an explicit body skips the folder template', async () => {
    await env.seed('noteTemplates', 't1', { name: 'T', title: '', body: 'TPL', properties: { status: 'offen' } });
    await env.seed('noteFolders', 'f1', { name: 'F', parentId: null, archived: false, defaultTemplateId: 't1' });
    const { id } = (await env.call('create_note', { title: 'X', folderId: 'f1', body: 'mein Text', tags: ['a'], color: 'blue' })) as { id: string };
    const d = (await env.store.get('notes', id))!.data;
    expect(d).toMatchObject({ body: 'mein Text', properties: {}, tags: ['a'], color: 'blue' });
    expect(d).not.toHaveProperty('templateId');
  });

  it('template placeholders need the date and time from the caller', async () => {
    await env.seed('noteTemplates', 't1', { name: 'T', title: '', body: 'x {{date}}', properties: {} });
    await env.seed('noteTemplates', 't2', { name: 'T2', title: '', body: 'x', properties: { zeit: '{{time}}' } });
    await env.seed('noteTemplates', 't3', { name: 'T3', title: '', body: '# {{title}}', properties: {} });
    await expect(env.call('create_note', { title: 'A', templateId: 't1' })).rejects.toThrow(/\{\{date\}\}.*local time/);
    await expect(env.call('create_note', { title: 'A', templateId: 't2' })).rejects.toThrow(/\{\{time\}\}/);
    await expect(env.call('create_note', { title: 'A', templateId: 't1', date: '07.12.2026' })).rejects.toThrow();
    expect(await env.call('create_note', { title: 'A', templateId: 't3' })).toHaveProperty('id');
  });

  it('a folder default template that no longer exists is ignored', async () => {
    await env.seed('noteFolders', 'f1', { name: 'F', parentId: null, archived: false, defaultTemplateId: 'gone' });
    const { id } = (await env.call('create_note', { title: 'X', folderId: 'f1' })) as { id: string };
    const d = (await env.store.get('notes', id))!.data;
    expect(d).toMatchObject({ body: '', properties: {} });
    expect(d).not.toHaveProperty('templateId');
  });

  it('templateId is not stored when an explicit body skipped the template', async () => {
    await env.seed('noteTemplates', 't1', { name: 'T', title: '', body: 'TPL', properties: {} });
    const { id } = (await env.call('create_note', { title: 'X', templateId: 't1', body: 'eigener Text' })) as { id: string };
    const d = (await env.store.get('notes', id))!.data;
    expect(d.body).toBe('eigener Text');
    expect(d).not.toHaveProperty('templateId');
  });

  it('unknown folder or template fails', async () => {
    await expect(env.call('create_note', { title: 'X', folderId: 'nope' })).rejects.toThrow(ToolError);
    await expect(env.call('create_note', { title: 'X', folderId: 'nope' })).rejects.toThrow('note folder not found: nope');
    await expect(env.call('create_note', { title: 'X', templateId: 'nope' })).rejects.toThrow('note template not found: nope');
  });
});

describe('update_note', () => {
  it('append keeps a concurrent app edit', async () => {
    await note('n1', { title: 'Alt', body: 'Erster Absatz' });
    const before = (await env.store.get('notes', 'n1'))!;
    const [r] = await env.appPush([updateOp('notes', before, { title: 'App-Titel', updatedAt: 50 }, 'app-edit-0001', 50)!]);
    expect(r!.status).toBe('applied');
    const res = (await env.call('update_note', { id: 'n1', append: 'Neu' })) as { changed: boolean };
    expect(res.changed).toBe(true);
    const d = (await env.store.get('notes', 'n1'))!.data;
    expect(d.title).toBe('App-Titel');
    expect(String(d.body).endsWith('\n\nNeu')).toBe(true);
    expect(d.body).toBe('Erster Absatz\n\nNeu');
    expect(await env.db.query(`select 1 from public.sync_conflicts`).then((r) => r.rows)).toEqual([]);
  });

  it('body together with append fails', async () => {
    await note('n1');
    await expect(env.call('update_note', { id: 'n1', body: 'a', append: 'b' })).rejects.toThrow(ToolError);
  });

  it('merges properties per key; null removes', async () => {
    await note('n1', { properties: { status: 'offen', firma: 'X', alt: 'y' } });
    await env.call('update_note', { id: 'n1', properties: { status: 'beworben', alt: null } });
    expect((await env.store.get('notes', 'n1'))!.data.properties).toEqual({ status: 'beworben', firma: 'X' });
  });

  it('updates meta fields and clears the colour', async () => {
    await env.seed('noteFolders', 'f1', { name: 'F', parentId: null, archived: false });
    await note('n1', { color: 'red', tags: ['a'] });
    await env.call('update_note', { id: 'n1', title: 'Neu', tags: ['b'], folderId: 'f1', pinned: true, archived: true, color: null });
    const d = (await env.store.get('notes', 'n1'))!.data;
    expect(d).toMatchObject({ title: 'Neu', tags: ['b'], folderId: 'f1', pinned: true, archived: true });
    expect(d).not.toHaveProperty('color');
    await env.call('update_note', { id: 'n1', folderId: null });
    expect((await env.store.get('notes', 'n1'))!.data.folderId).toBeNull();
  });

  it('reports no change and rejects unknown ids and folders', async () => {
    await note('n1', { title: 'Same' });
    expect(await env.call('update_note', { id: 'n1', title: 'Same' })).toEqual({ id: 'n1', changed: false });
    await expect(env.call('update_note', { id: 'zz', title: 'x' })).rejects.toThrow('note not found: zz');
    await expect(env.call('update_note', { id: 'n1', folderId: 'zz' })).rejects.toThrow('note folder not found: zz');
  });
});

describe('get_note', () => {
  it('returns the note with titled links', async () => {
    await note('n1', { body: 'Text' });
    await note('n2', { title: 'Andere' });
    await env.seed('tasks', 't1', { title: 'Aufgabe' });
    const link = (id: string, from: object, to: object, fk: string, tk: string) => env.seed('links', id, { from, to, fromKey: fk, toKey: tk });
    await link('l1', { type: 'note', id: 'n1' }, { type: 'task', id: 't1' }, 'note:n1', 'task:t1');
    await link('l2', { type: 'note', id: 'n2' }, { type: 'note', id: 'n1' }, 'note:n2', 'note:n1');
    const r = (await env.call('get_note', { id: 'n1' })) as { body: string; links: unknown[] };
    expect(r.body).toBe('Text');
    expect(r.links).toEqual(expect.arrayContaining([
      { direction: 'outgoing', type: 'task', id: 't1', title: 'Aufgabe' },
      { direction: 'incoming', type: 'note', id: 'n2', title: 'Andere' },
    ]));
    expect(r.links).toHaveLength(2);
    await expect(env.call('get_note', { id: 'zz' })).rejects.toThrow('note not found: zz');
  });
});

describe('delete_note', () => {
  it('removes its links and reminders in one go', async () => {
    await note('n1');
    await note('n2');
    await env.seed('links', 'l1', { fromKey: 'note:n1', toKey: 'note:n2', from: { type: 'note', id: 'n1' }, to: { type: 'note', id: 'n2' } });
    await env.seed('links', 'l2', { fromKey: 'task:t', toKey: 'note:n1', from: { type: 'task', id: 't' }, to: { type: 'note', id: 'n1' } });
    await env.seed('links', 'l3', { fromKey: 'note:n2', toKey: 'task:t', from: { type: 'note', id: 'n2' }, to: { type: 'task', id: 't' } });
    await env.seed('reminders', 'r1', { title: 'R', sourceType: 'note', sourceId: 'n1' });
    expect(await env.call('delete_note', { id: 'n1' })).toMatchObject({ deleted: true, removedLinks: 2 });
    expect(await env.store.get('notes', 'n1')).toBeNull();
    expect(await env.store.get('links', 'l1')).toBeNull();
    expect(await env.store.get('links', 'l2')).toBeNull();
    expect(await env.store.get('links', 'l3')).not.toBeNull();
    expect(await env.store.get('reminders', 'r1')).toBeNull();
    expect(await env.store.get('notes', 'n2')).not.toBeNull();
    expect((await env.row('notes', 'n1'))?.deleted).toBe(true);
    await expect(env.call('delete_note', { id: 'n1' })).rejects.toThrow('note not found: n1');
  });
});

describe('create_note_folder', () => {
  it('creates folders, nested ones need an existing parent', async () => {
    const { id } = (await env.call('create_note_folder', { name: '  Jobs ' })) as { id: string };
    expect((await env.store.get('noteFolders', id))!.data).toMatchObject({ name: 'Jobs', parentId: null, archived: false });
    const child = (await env.call('create_note_folder', { name: 'Sub', parentId: id })) as { id: string };
    expect((await env.store.get('noteFolders', child.id))!.data.parentId).toBe(id);
    await expect(env.call('create_note_folder', { name: 'X', parentId: 'zz' })).rejects.toThrow('note folder not found: zz');
  });
});


describe('delete_note order', () => {
  it('sends the note delete last', async () => {
    await note('n1');
    await note('n2');
    await env.seed('links', 'l1', { from: { type: 'note', id: 'n2' }, to: { type: 'note', id: 'n1' }, fromKey: 'note:n2', toKey: 'note:n1', createdAt: 1 });
    const sent: string[] = [];
    const push = env.store.push.bind(env.store);
    env.store.push = async (ops) => (sent.push(...ops.map((o) => `${o.table}:${o.kind}`)), push(ops));
    await env.call('delete_note', { id: 'n1' });
    expect(sent).toEqual(['links:delete', 'notes:delete']);
  });
});
