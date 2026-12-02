import { beforeEach, describe, expect, it } from 'vitest';
import { AlineDB, __setDb, db } from '../db/db';
import { createTask, deleteTasks, updateTask, createSeries, generateSeriesOccurrences, setTaskStatus } from '../db/services/tasks';
import { createNote, saveNote } from '../db/services/notes';
import { createRecurring, generatePlanned, ensureDefaultCategories } from '../db/services/finance';
import { createBackup, restoreBackup, resetAllData, validateBackup } from '../db/services/backup';
import { updateSettings } from '../db/services/settings';
import { patchConfig } from './state';
import { applyChanges } from './apply';
import { startUpload } from './initial';
import { isUnset } from '../../shared/sync/protocol.ts';

async function enableSync() {
  await patchConfig({ enabled: true, initialDone: true, deviceId: 'dev-a' });
}

beforeEach(async () => {
  __setDb(new AlineDB(`sync-${Math.random()}`));
  await db.open();
});

describe('outbox middleware', () => {
  it('records nothing while sync is not set up (local-only mode is unchanged)', async () => {
    await createTask({ title: 'lokal' });
    expect(await db.syncOutbox.count()).toBe(0);
  });

  it('queues a change in the same transaction as the write', async () => {
    await enableSync();
    const t = await createTask({ title: 'Steuer' });
    const ops = await db.syncOutbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ table: 'tasks', id: t.id, kind: 'put', baseRev: null, sentAt: null });
    expect(ops[0]!.fields!.title).toBe('Steuer');
    expect(isUnset(ops[0]!.base!.title)).toBe(true);
  });

  it('a failing transaction queues nothing (no change without op, no op without change)', async () => {
    await enableSync();
    await expect(
      db.transaction('rw', db.tasks, async () => {
        await db.tasks.add({ id: 'x', title: 'x' } as never);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await db.tasks.count()).toBe(0);
    expect(await db.syncOutbox.count()).toBe(0);
  });

  it('coalesces unsent edits of the same entity and keeps the original base', async () => {
    await enableSync();
    const t = await createTask({ title: 'A' });
    await updateTask(t.id, { title: 'B' });
    await updateTask(t.id, { priority: 'high' });
    const ops = await db.syncOutbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.fields).toMatchObject({ title: 'B', priority: 'high' });
  });

  it('does not merge into an op that was already sent (its id may be applied on the server)', async () => {
    await enableSync();
    const t = await createTask({ title: 'A' });
    await db.syncOutbox.toCollection().modify({ sentAt: 1 });
    await setTaskStatus(t.id, true);
    const ops = await db.syncOutbox.orderBy('seq').toArray();
    expect(ops).toHaveLength(2);
    expect(ops[1]!.fields).toMatchObject({ status: 'done' });
    expect(ops[1]!.base).toMatchObject({ status: 'open' });
  });

  it('records deletions and drops device-local fields', async () => {
    await enableSync();
    await db.reminders.put({ id: 'r', sourceType: 'standalone', title: 'R', date: '2026-12-01', time: '09:00', timeZone: 'Europe/Berlin', nextAt: 1, occurrenceDate: '2026-12-01', status: 'active', createdAt: 1, updatedAt: 1 });
    await db.syncOutbox.clear();
    await db.reminders.update('r', { notifiedAt: 5 }); // device-local: nothing to sync
    expect(await db.syncOutbox.count()).toBe(0);
    const t = await createTask({ title: 'weg' });
    await db.syncOutbox.toCollection().modify({ sentAt: 1 });
    await deleteTasks([t.id]);
    const del = (await db.syncOutbox.toArray()).find((o) => o.kind === 'delete');
    expect(del).toMatchObject({ table: 'tasks', id: t.id });
  });

  it('notes: the local edit counter is not synced, content is', async () => {
    await enableSync();
    const n = await createNote({ title: 'N' });
    await db.syncOutbox.toCollection().modify({ sentAt: 1 });
    await saveNote(n.id, n.rev, { title: 'N2' });
    const op = (await db.syncOutbox.orderBy('seq').toArray()).at(-1)!;
    expect(op.fields!.title).toBe('N2');
    expect(op.fields!.rev).toBeUndefined();
    expect(op.snapshot!.rev).toBeUndefined();
  });

  it('pending operations survive an app restart', async () => {
    await enableSync();
    await createTask({ title: 'bleibt' });
    const name = db.name;
    db.close();
    __setDb(new AlineDB(name));
    await db.open();
    expect(await db.syncOutbox.count()).toBe(1);
  });
});

describe('applying server changes', () => {
  it('does not queue remote data', async () => {
    await enableSync();
    await applyChanges([{ table: 'tasks', id: 'r1', rev: 3, deleted: false, data: { id: 'r1', title: 'vom Server', status: 'open' } }], 3);
    expect(await db.tasks.get('r1')).toMatchObject({ title: 'vom Server' });
    expect(await db.syncOutbox.count()).toBe(0);
    expect((await db.syncState.get('config'))!.cursor).toBe(3);
    expect(await db.syncRevs.get('tasks:r1')).toEqual({ key: 'tasks:r1', rev: 3 });
  });

  it('never overwrites an unsynchronised local change with an older server state (rebase)', async () => {
    await enableSync();
    const t = await createTask({ title: 'A', priority: 'low' });
    await db.syncOutbox.clear(); // creation acknowledged by the server
    await updateTask(t.id, { title: 'lokal' }); // still pending
    const server = { ...(await db.tasks.get(t.id))!, title: 'A', priority: 'urgent' };
    await applyChanges([{ table: 'tasks', id: t.id, rev: 9, deleted: false, data: server as never }], 9);
    expect(await db.tasks.get(t.id)).toMatchObject({ title: 'lokal', priority: 'urgent' });
  });

  it('a queued local delete keeps the record deleted; a remote delete removes an untouched record', async () => {
    await enableSync();
    const a = await createTask({ title: 'a' });
    const b = await createTask({ title: 'b' });
    await db.syncOutbox.clear();
    await deleteTasks([a.id]);
    await applyChanges([{ table: 'tasks', id: a.id, rev: 5, deleted: false, data: { id: a.id, title: 'a' } }], 5);
    expect(await db.tasks.get(a.id)).toBeUndefined();
    await applyChanges([{ table: 'tasks', id: b.id, rev: 6, deleted: true }], 6);
    expect(await db.tasks.get(b.id)).toBeUndefined();
  });

  it('keeps device-local settings when settings arrive from another device', async () => {
    await updateSettings({ notificationsEnabled: true, displayName: 'Mac' });
    await enableSync();
    await applyChanges([{ table: 'settings', id: 'app', rev: 2, deleted: false, data: { id: 'app', displayName: 'Handy', notificationsEnabled: false } }], 2);
    expect(await db.settings.get('app')).toMatchObject({ displayName: 'Handy', notificationsEnabled: true });
  });

  it('bumps the local note counter so an open editor notices remote content', async () => {
    await enableSync();
    const n = await createNote({ title: 'x' });
    await db.syncOutbox.clear();
    await applyChanges([{ table: 'notes', id: n.id, rev: 4, deleted: false, data: { ...n, rev: undefined, title: 'remote' } as never }], 4);
    expect((await db.notes.get(n.id))!.rev).toBe(n.rev + 1);
  });
});

describe('recurring generation across devices', () => {
  it('two devices generate identical occurrence records (same IDs, same content)', async () => {
    const runOn = async (name: string) => {
      __setDb(new AlineDB(name));
      await db.open();
      await db.taskSeries.put({ id: 'ser', title: 'Müll', description: '', priority: 'medium', projectId: null, tags: [], checklist: [{ id: 'c1', text: 'Tonne', done: false }], rule: { freq: 'weekly', interval: 1, byWeekday: [0] } as never, anchorDate: '2026-11-30', exceptions: [], active: true, createdAt: 1, updatedAt: 1 });
      await generateSeriesOccurrences('2026-12-01', 'ser');
      await db.recurring.put({ id: 'rec', type: 'expense', title: 'Miete', amountMinor: 90000, currency: 'EUR', categoryId: null, rule: { freq: 'monthly', interval: 1 } as never, anchorDate: '2026-12-01', isSubscription: false, autoPost: true, active: true, createdAt: 1, updatedAt: 1 });
      await generatePlanned('2026-12-01');
      await ensureDefaultCategories();
      const strip = (r: object) => { const { createdAt: _c, updatedAt: _u, ...rest } = r as Record<string, unknown>; return rest; };
      return {
        tasks: (await db.tasks.toArray()).map(strip),
        planned: (await db.planned.toArray()).map(strip),
        tx: (await db.transactions.toArray()).map(strip),
        cats: (await db.categories.toArray()).map((c) => c.id),
      };
    };
    const a = await runOn(`dev-a-${Math.random()}`);
    const b = await runOn(`dev-b-${Math.random()}`);
    expect(a.tasks.length).toBeGreaterThan(0);
    expect(a.tx).toHaveLength(1); // auto-posted rent on its due date
    expect(b).toEqual(a);
  });

  it('opening the app repeatedly does not create duplicates', async () => {
    const s = await createSeries({ title: 'Täglich', rule: { freq: 'daily', interval: 1 } as never, anchorDate: '2026-12-01' }, '2026-12-01');
    const n1 = await db.tasks.where('seriesId').equals(s.id).count();
    await generateSeriesOccurrences('2026-12-01');
    await generateSeriesOccurrences('2026-12-01');
    expect(await db.tasks.where('seriesId').equals(s.id).count()).toBe(n1);
    await createRecurring({ type: 'income', title: 'Gehalt', amountMinor: 300000, currency: 'EUR', categoryId: null, rule: { freq: 'monthly', interval: 1 } as never, anchorDate: '2026-12-01', isSubscription: false, autoPost: false }, '2026-12-01');
    await generatePlanned('2026-12-01');
    const p1 = await db.planned.count();
    await generatePlanned('2026-12-01');
    expect(await db.planned.count()).toBe(p1);
  });
});

describe('initial upload and backups while syncing', () => {
  it('uploads every record with its original ID', async () => {
    const t = await createTask({ title: 'vorher' });
    await patchConfig({ enabled: true, initialDone: false });
    await createTask({ title: 'während der Entscheidung' }); // not recorded before the initial transfer
    expect(await db.syncOutbox.count()).toBe(0);
    const n = await startUpload();
    const ops = await db.syncOutbox.toArray();
    expect(n).toBe(ops.length);
    expect(ops.some((o) => o.table === 'tasks' && o.id === t.id)).toBe(true);
    expect((await db.syncState.get('config'))!.initialDone).toBe(true);
  });

  it('blocks backup import and reset while sync is active (no unconfirmed mass deletion)', async () => {
    await createTask({ title: 'x' });
    const report = validateBackup(JSON.stringify(await createBackup()));
    await enableSync();
    await expect(restoreBackup(report)).rejects.toThrow(/Synchronisierung ist aktiv/);
    await expect(resetAllData()).rejects.toThrow(/Synchronisierung ist aktiv/);
    expect(await db.tasks.count()).toBe(1);
  });

  it('backups contain no device identity or sync state', async () => {
    await enableSync();
    await createTask({ title: 'x' });
    const b = await createBackup();
    expect(JSON.stringify(b)).not.toMatch(/syncOutbox|syncState|dev-a/);
  });
});

describe('habit day status (Geschafft / In Arbeit / Nicht geschafft)', () => {
  it('sets coherent records for binary and metric habits and resets on null', async () => {
    const { setDayStatus } = await import('../db/services/habits');
    const { dayState } = await import('../domain/habits');
    const habit = { id: 'h', name: 'Lesen', description: '', groupId: null, icon: 'book', startDate: '2026-11-01', trackingType: 'binary' as const, metrics: [], versions: [{ effectiveFrom: '2026-11-01', schedule: { kind: 'daily' as const }, targets: {}, completionMode: 'all' as const }], pauses: [], order: 0, archived: false, milestones: [], createdAt: 1, updatedAt: 1 };
    const state = async (d: string) => dayState(habit, d, await db.habitLogs.get(`h|day|${d}`), '2026-12-01');
    await setDayStatus(habit, '2026-12-01', 'inProgress');
    expect(await state('2026-12-01')).toBe('partial');
    await setDayStatus(habit, '2026-12-01', 'done');
    expect(await db.habitLogs.get('h|day|2026-12-01')).toMatchObject({ completed: true });
    expect(await state('2026-12-01')).toBe('done');
    await setDayStatus(habit, '2026-12-01', 'failed');
    expect(await state('2026-12-01')).toBe('failed');
    await setDayStatus(habit, '2026-12-01', null);
    expect(await db.habitLogs.get('h|day|2026-12-01')).toBeUndefined();
    // "In Arbeit" left on a past day counts as not achieved.
    await setDayStatus(habit, '2026-11-30', 'inProgress');
    expect(await state('2026-11-30')).toBe('missed');
  });
});

describe('v4 migration while sync is active', () => {
  it('queues the Markdown conversion for the server', async () => {
    const Dexie = (await import('dexie')).default;
    const { SCHEMA_V3 } = await import('../db/db');
    const name = `mig4-${Math.random()}`;
    const v3 = new Dexie(name);
    v3.version(3).stores(SCHEMA_V3);
    await v3.open();
    await v3.table('syncState').put({ key: 'config', enabled: true, initialDone: true });
    await v3.table('notes').add({ id: 'n', title: 'Alt', folderId: null, tags: [], pinned: false, favorite: false, archived: false, rev: 1, content: { version: 1, blocks: [{ id: 'p', type: 'paragraph', text: 'Hallo' }] }, createdAt: 1, updatedAt: 1 });
    v3.close();
    __setDb(new AlineDB(name));
    await db.open();
    const op = (await db.syncOutbox.toArray()).find((o) => o.table === 'notes')!;
    expect(op.fields).toMatchObject({ body: 'Hallo\n', properties: {} });
    expect(isUnset(op.fields!.content)).toBe(true);
    expect(op.base!.content).toMatchObject({ blocks: [{ text: 'Hallo' }] });
  });
});
