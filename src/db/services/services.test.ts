import { beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { AlineDB, __setDb, db, SCHEMA_V1, SCHEMA_VERSION } from '../db';
import { createSeries, createTask, deleteProject, createProject, editSeriesFrom, generateSeriesOccurrences, setTaskStatus, updateTask } from './tasks';
import { createGroup, createHabit, deleteGroup, moveGroup, setBinary, startTimer, pauseTimer, stopTimer, incrementMetric, setOutcome } from './habits';
import { createFolder, createNote, createNoteFromTemplate, deleteFolder, moveFolder, saveAsTemplate, saveNote } from './notes';
import { confirmPlanned, createRecurring, deleteTransactions, ensureDefaultCategories, generatePlanned, setBudget, carryBudgets } from './finance';
import { createBackup, mergeBackup, planMergeImport, restoreBackup, validateBackup } from './backup';
import { updateSettings } from './settings';
import { logId } from '../../domain/habits';
import { loadDemoData, removeDemoData } from './starter';

beforeEach(async () => {
  __setDb(new AlineDB(`test-${Math.random()}`));
  await db.open();
});

describe('tasks service', () => {
  it('create, edit, complete, reopen; date-only stays date-only', async () => {
    const t = await createTask({ title: '  Einkaufen  ', dueDate: '2026-11-30' });
    expect(t.title).toBe('Einkaufen');
    await updateTask(t.id, { priority: 'high', checklist: [{ id: 'c', text: 'Milch', done: false }] });
    await setTaskStatus(t.id, true);
    let r = await db.tasks.get(t.id);
    expect(r).toMatchObject({ status: 'done', priority: 'high', dueDate: '2026-11-30' });
    expect(r!.dueTime).toBeUndefined();
    await setTaskStatus(t.id, false);
    r = await db.tasks.get(t.id);
    expect(r!.status).toBe('open');
    expect(r!.completedAt).toBeUndefined();
  });
  it('recurring generation is idempotent and completing one occurrence leaves others open', async () => {
    const s = await createSeries({ title: 'Miete prüfen', rule: { freq: 'monthly', interval: 1 }, anchorDate: '2026-01-31' }, '2026-01-01');
    await generateSeriesOccurrences('2026-01-01');
    await generateSeriesOccurrences('2026-01-01');
    // Simulate a lost generatedThrough marker (e.g. another tab) — the unique key still prevents duplicates.
    await db.taskSeries.update(s.id, { generatedThrough: undefined });
    await generateSeriesOccurrences('2026-01-01');
    const occ = await db.tasks.where('seriesId').equals(s.id).sortBy('occurrenceDate');
    expect(occ.map((o) => o.occurrenceDate)).toEqual(['2026-01-31']);
    await generateSeriesOccurrences('2026-04-01');
    const all = await db.tasks.where('seriesId').equals(s.id).sortBy('occurrenceDate');
    expect(all.map((o) => o.occurrenceDate)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    await setTaskStatus(all[0]!.id, true);
    expect((await db.tasks.get(all[1]!.id))!.status).toBe('open');
  });
  it('edit this and future occurrences splits the series', async () => {
    const s = await createSeries({ title: 'Joggen', rule: { freq: 'daily', interval: 1 }, anchorDate: '2026-11-01' }, '2026-11-01');
    const before = await db.tasks.where('seriesId').equals(s.id).count();
    expect(before).toBeGreaterThan(30);
    const n = await editSeriesFrom(s.id, '2026-11-10', { title: 'Laufen', rule: { freq: 'weekly', interval: 1, byWeekday: [0] } }, '2026-11-01');
    const old = await db.tasks.where('seriesId').equals(s.id).toArray();
    expect(old.every((t) => t.occurrenceDate! < '2026-11-10')).toBe(true);
    const neu = await db.tasks.where('seriesId').equals(n.id).sortBy('occurrenceDate');
    expect(neu[0]).toMatchObject({ title: 'Laufen', occurrenceDate: '2026-11-16' });
  });
  it('project deletion moves or deletes explicitly', async () => {
    const p = await createProject('A');
    const t = await createTask({ title: 'x', projectId: p.id });
    await deleteProject(p.id, { kind: 'move', to: null });
    expect((await db.tasks.get(t.id))!.projectId).toBeNull();
    const p2 = await createProject('B');
    const t2 = await createTask({ title: 'y', projectId: p2.id });
    await deleteProject(p2.id, { kind: 'delete' });
    expect(await db.tasks.get(t2.id)).toBeUndefined();
  });
});

describe('habits service', () => {
  const binary = { trackingType: 'binary' as const, metrics: [], icon: 'circle', startDate: '2026-11-01', version: { schedule: { kind: 'daily' as const }, targets: {}, completionMode: 'all' as const } };
  it('group deletion never deletes habits; moves prevent cycles', async () => {
    const g = await createGroup('Gesundheit', null);
    const sub = await createGroup('Sport', g.id);
    const h = await createHabit({ ...binary, name: 'Laufen', groupId: sub.id });
    await expect(moveGroup(g.id, sub.id)).rejects.toThrow();
    await deleteGroup(sub.id);
    expect((await db.habits.get(h.id))!.groupId).toBe(g.id);
    await deleteGroup(g.id);
    expect((await db.habits.get(h.id))!.groupId).toBeNull();
  });
  it('binary toggle and outcome override keep measurements', async () => {
    const h = await createHabit({ ...binary, name: 'Lesen', groupId: null, trackingType: 'numeric', metrics: [{ id: 'm', name: 'Seiten', kind: 'number', countsForCompletion: true }], version: { ...binary.version, targets: { m: 20 } } });
    await incrementMetric(h.id, '2026-11-10', 'm', 5);
    await setOutcome(h.id, '2026-11-10', 'done');
    await setOutcome(h.id, '2026-11-10', null);
    expect((await db.habitLogs.get(logId(h.id, 'day', '2026-11-10')))!.values.m).toBe(5);
    const b = await createHabit({ ...binary, name: 'Med', groupId: null });
    await setBinary(b.id, '2026-11-10', true);
    await setBinary(b.id, '2026-11-10', false);
    expect(await db.habitLogs.get(logId(b.id, 'day', '2026-11-10'))).toBeUndefined();
  });
  it('timer persists timestamps and adds seconds on stop', async () => {
    const h = await createHabit({ ...binary, name: 'Lernen', groupId: null, trackingType: 'duration', metrics: [{ id: 'd', name: 'Dauer', kind: 'duration', countsForCompletion: true }] });
    await startTimer(h.id, '2026-11-10', 'd');
    const l = await db.habitLogs.get(logId(h.id, 'day', '2026-11-10'));
    expect(typeof l!.timer!.runningSince).toBe('number');
    // Simulate 90 s elapsed before a reload
    await db.habitLogs.update(l!.id, { timer: { ...l!.timer!, runningSince: Date.now() - 90_000 } });
    await pauseTimer(h.id, '2026-11-10');
    await stopTimer(h.id, '2026-11-10');
    const after = await db.habitLogs.get(l!.id);
    expect(after!.values.d).toBeGreaterThanOrEqual(90);
    expect(after!.timer).toBeUndefined();
  });
});

describe('notes service', () => {
  it('detects concurrent edits instead of overwriting', async () => {
    const n = await createNote({ title: 'A' });
    const r1 = await saveNote(n.id, 1, { title: 'Tab 1' });
    expect(r1.ok).toBe(true);
    const r2 = await saveNote(n.id, 1, { title: 'Tab 2' });
    expect(r2).toMatchObject({ ok: false, reason: 'conflict' });
    expect((await db.notes.get(n.id))!.title).toBe('Tab 1');
  });
  it('templates fill {{title}}/{{date}} and later template edits do not change notes', async () => {
    const t = await saveAsTemplate('Tagebuch', 'Tagebuch {{date}}', '# {{title}}\n\n- [ ] ', { datum: '{{date}}', stimmung: '' });
    const a = await createNoteFromTemplate(t.id, null);
    expect(a.title).toMatch(/^Tagebuch \d{4}-\d{2}-\d{2}$/);
    expect(a.body).toBe(`# ${a.title}\n\n- [ ] `);
    expect(a.properties.datum).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await db.noteTemplates.update(t.id, { body: 'geändert' });
    expect((await db.notes.get(a.id))!.body).toBe(`# ${a.title}\n\n- [ ] `);
  });
  it('wiki links feed the link index, resolve notes before tasks, and follow renames', async () => {
    const task = await createTask({ title: 'Steuer abgeben' });
    const target = await createNote({ title: 'Idee' });
    const n = await createNote({ title: 'Plan', body: 'Siehe [[Idee]] und [[Steuer abgeben]] und [[Fehlt noch]]. `[[nicht im Code]]`' });
    const out = (await db.links.where('fromKey').equals(`note:${n.id}`).toArray()).map((l) => l.toKey).sort();
    expect(out).toEqual([`note:${target.id}`, `task:${task.id}`].sort());
    // A note created later with the missing title is linked too.
    const later = await createNote({ title: 'Fehlt noch' });
    const { refreshLinksForTitle, cascadeRename } = await import('./notes');
    await refreshLinksForTitle('Fehlt noch');
    expect((await db.links.where('toKey').equals(`note:${later.id}`).count())).toBe(1);
    // Renaming the target rewrites links in other notes (like Obsidian).
    await saveNote(target.id, target.rev, { title: 'Große Idee' });
    expect(await cascadeRename('Idee', 'Große Idee', { type: 'note', id: target.id })).toBe(1);
    expect((await db.notes.get(n.id))!.body).toContain('[[Große Idee]]');
    // Renaming a task does the same.
    await updateTask(task.id, { title: 'Steuererklärung' });
    expect((await db.notes.get(n.id))!.body).toContain('[[Steuererklärung]]');
    // Removing a link removes it from the index.
    const cur = (await db.notes.get(n.id))!;
    await saveNote(n.id, cur.rev, { body: 'Nur noch [[Große Idee]]' });
    expect((await db.links.where('fromKey').equals(`note:${n.id}`).toArray()).map((l) => l.toKey)).toEqual([`note:${target.id}`]);
  });
  it('folder deletion policies and cycle prevention', async () => {
    const f = await createFolder('Uni', null);
    const sub = await createFolder('Kurs A', f.id);
    const note = await createNote({ title: 'x', folderId: sub.id });
    await expect(moveFolder(f.id, sub.id)).rejects.toThrow();
    await deleteFolder(sub.id, 'move');
    expect((await db.notes.get(note.id))!.folderId).toBe(f.id);
    await deleteFolder(f.id, 'delete');
    expect(await db.notes.get(note.id)).toBeUndefined();
  });
});

describe('finance service', () => {
  it('planned occurrences are not duplicated and confirmation is separate from actual', async () => {
    await ensureDefaultCategories();
    const r = await createRecurring({ type: 'expense', title: 'Miete', amountMinor: 95000, currency: 'EUR', categoryId: null, rule: { freq: 'monthly', interval: 1 }, anchorDate: '2026-11-01', isSubscription: false, autoPost: false }, '2026-11-15');
    await generatePlanned('2026-11-15');
    await db.recurring.update(r.id, { generatedThrough: undefined });
    await generatePlanned('2026-11-15');
    const planned = await db.planned.where('recurringId').equals(r.id).sortBy('dueDate');
    expect(planned.map((p) => p.scheduledDate)).toEqual(['2026-11-01', '2026-12-01']);
    expect(await db.transactions.count()).toBe(0);
    await confirmPlanned(planned[0]!.id);
    await confirmPlanned(planned[0]!.id);
    expect(await db.transactions.count()).toBe(1);
    const tx = (await db.transactions.toArray())[0]!;
    await deleteTransactions([tx.id]);
    expect((await db.planned.get(planned[0]!.id))!.status).toBe('planned');
  });
  it('carries budgets explicitly', async () => {
    await setBudget('2026-10', null, 'EUR', 100000);
    expect(await carryBudgets('2026-11')).toBe(1);
    expect(await carryBudgets('2026-11')).toBe(0);
  });
});

describe('backup', () => {
  it('round-trips all data', async () => {
    await updateSettings({ displayName: 'Kim' });
    await createTask({ title: 'Sichern' });
    await createNote({ title: 'Notiz' });
    const backup = await createBackup();
    const text = JSON.stringify(backup);
    __setDb(new AlineDB(`restore-${Math.random()}`));
    const report = validateBackup(text);
    expect(report.ok).toBe(true);
    await restoreBackup(report);
    expect(await db.tasks.count()).toBe(1);
    expect((await db.settings.get('app'))!.displayName).toBe('Kim');
  });
  it('invalid import leaves data unchanged', async () => {
    await createTask({ title: 'Bleibt' });
    expect(validateBackup('{nope').ok).toBe(false);
    const bad = { format: 'aline-backup', formatVersion: 1, schemaVersion: 2, data: { tasks: [{ id: 'x', title: 'a', status: 'weird' }] } };
    const r = validateBackup(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    await expect(restoreBackup(r)).rejects.toThrow();
    expect(await db.tasks.count()).toBe(1);
  });
  it('a failing write inside restore rolls back', async () => {
    await createTask({ title: 'Original' });
    const report = validateBackup(JSON.stringify({ format: 'aline-backup', formatVersion: 1, schemaVersion: 2, data: { tasks: [{ id: 'a', title: 'neu', status: 'open', occurrenceKey: 'k' }, { id: 'b', title: 'neu2', status: 'open' }] } }));
    // Inject a constraint violation the validator cannot see: duplicate unique key across rows of another table.
    report.data!.planned = [{ id: 'p1', occurrenceKey: 'dup', dueDate: '2026-01-01', recurringId: 'r' }, { id: 'p2', occurrenceKey: 'dup', dueDate: '2026-01-01', recurringId: 'r' }];
    await expect(restoreBackup(report)).rejects.toThrow();
    const titles = (await db.tasks.toArray()).map((t) => t.title);
    expect(titles).toEqual(['Original']);
  });
  it('merge import adds only missing records and never overwrites or deletes', async () => {
    await updateSettings({ displayName: 'Alt' });
    const a = await createTask({ title: 'A' });
    const b = await createTask({ title: 'B' });
    const backup = JSON.stringify(await createBackup());
    // After the backup: B is edited locally, C is new, A stays identical.
    await updateTask(b.id, { title: 'B (neu)' });
    const c = await createTask({ title: 'C' });
    await updateSettings({ displayName: 'Neu' });
    // The backup also contains a record this device no longer has.
    const report = validateBackup(backup);
    const extra = { ...report.data!.tasks![0]!, id: 'from-backup', title: 'Nur in der Sicherung' };
    report.data!.tasks!.push(extra);
    const plan = await planMergeImport(report);
    expect(plan.tables.tasks).toEqual({ add: 1, identical: 1, kept: 1 });
    expect(await db.tasks.count()).toBe(3); // the plan changes nothing
    await mergeBackup(report);
    expect((await db.tasks.toArray()).map((t) => t.title).sort()).toEqual(['A', 'B (neu)', 'C', 'Nur in der Sicherung']);
    expect(await db.tasks.get(a.id)).toBeTruthy();
    expect(await db.tasks.get(c.id)).toBeTruthy();
    expect((await db.settings.get('app'))!.displayName).toBe('Neu');
    // Importing the same file again adds nothing (no duplicates).
    expect((await mergeBackup(report)).add).toBe(0);
    expect(await db.tasks.count()).toBe(4);
  });
  it('rejects backups from newer schema versions', () => {
    expect(validateBackup(JSON.stringify({ format: 'aline-backup', formatVersion: 1, schemaVersion: 99, data: {} })).ok).toBe(false);
  });
});

describe('migration', () => {
  it('upgrades a v1 database to the current schema and preserves data', async () => {
    const name = `mig-${Math.random()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores(SCHEMA_V1);
    await v1.open();
    const blocks = [
      { id: 'b1', type: 'heading', level: 1, text: 'Überblick' },
      { id: 'b2', type: 'paragraph', text: 'Text' },
      { id: 'b3', type: 'field', field: { id: 'f1', label: 'Budget', type: 'currency', value: { amountMinor: 12345, currency: 'EUR' } } },
      { id: 'b4', type: 'field', field: { id: 'f2', label: 'Status', type: 'select', value: 'o1', options: [{ id: 'o1', label: 'Offen' }] } },
      { id: 'b5', type: 'link', target: { type: 'task', id: 't1' } },
      { id: 'b6', type: 'checklist', items: [{ id: 'i1', text: 'Eins', checked: true }, { id: 'i2', text: 'Zwei' }] },
    ];
    await v1.table('tasks').add({ id: 't1', title: 'Steuer', description: '', status: 'open', priority: 'medium', projectId: null, tags: [], checklist: [], order: 1, createdAt: 1, updatedAt: 1 });
    await v1.table('notes').add({ id: 'n1', title: 'Alt', folderId: null, tags: [], pinned: false, favorite: false, archived: false, content: { version: 1, blocks }, updatedAt: 5 });
    await v1.table('budgets').add({ id: 'b', month: '2026-11', categoryId: null, amountMinor: 1, currency: 'EUR', updatedAt: 1 });
    v1.close();
    const v2 = new AlineDB(name);
    await v2.open();
    expect(v2.verno).toBe(SCHEMA_VERSION);
    const n = await v2.notes.get('n1');
    expect(n).toMatchObject({ title: 'Alt', rev: 2, createdAt: 5, properties: { Budget: '123.45 EUR', Status: 'Offen' } });
    expect(n!.body).toBe('# Überblick\n\nText\n\n[[Steuer]]\n\n- [x] Eins\n- [ ] Zwei\n');
    expect((n as unknown as Record<string, unknown>).content).toBeUndefined();
    // The original block content is kept and restorable.
    const rev = (await v2.noteRevisions.where('noteId').equals('n1').toArray())[0]!;
    expect(rev).toMatchObject({ reason: 'migration' });
    expect(rev.legacyContent!.blocks).toHaveLength(6);
    // The [[link]] is in the link index.
    expect((await v2.links.where('fromKey').equals('note:n1').first())?.toKey).toBe('task:t1');
    expect((await v2.budgets.get('b'))!.warnAt).toBe(80);
    // Sync is not set up: nothing is queued by the migrations.
    expect(await v2.syncOutbox.count()).toBe(0);
    expect(await v2.syncState.get('config')).toBeUndefined();
  });
});

describe('demo data', () => {
  it('loads and removes only demo records', async () => {
    const mine = await createTask({ title: 'Meine Aufgabe', tags: ['demo'] });
    await loadDemoData('2026-11-30');
    expect(await db.tasks.count()).toBeGreaterThan(3);
    await removeDemoData();
    const left = await db.tasks.toArray();
    expect(left.map((t) => t.id)).toEqual([mine.id]);
    expect(await db.habits.count()).toBe(0);
    expect(await db.planned.count()).toBe(0);
  });
});
