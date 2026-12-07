// @vitest-environment node
/**
 * End to end: two devices (separate IndexedDB databases) of one account synchronise through the
 * real Postgres functions — outbox middleware → sync_push → sync_pull → apply/rebase — including
 * the first-connection migration (upload / merge), offline queueing, conflicts and deletions.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlineDB, __setDb, db } from '../../src/db/db';
import { createTask, deleteTasks, setTaskStatus, updateTask } from '../../src/db/services/tasks';
import { createNote, saveNote } from '../../src/db/services/notes';
import { ensureDefaultCategories } from '../../src/db/services/finance';
import { patchConfig, getConfig } from '../../src/sync/state';
import { runSync } from '../../src/sync/engine';
import { assessInitial, startMerge, startUpload } from '../../src/sync/initial';
import { setRemoteForTests, type Remote } from '../../src/sync/remote';
import { ApiError } from '../../src/sync/errors';
import { addUser, asUser, createDb, rpc, type Db } from './db';

const USER = '00000000-0000-4000-8000-0000000000c1';
let pg: Db;
let offline = false;

/** The production transport, but calling the SQL functions directly as the signed-in user. */
const pgRemote: Remote = {
  async push(ops) {
    if (offline) throw new ApiError(0, 'offline');
    const { deviceId } = await getConfig();
    return asUser(pg, USER, () => rpc(pg, 'sync_push', [deviceId, ops]));
  },
  async pull(since, limit = 500) {
    if (offline) throw new ApiError(0, 'offline');
    return asUser(pg, USER, () => rpc(pg, 'sync_pull', [since, limit]));
  },
  async conflicts() {
    if (offline) throw new ApiError(0, 'offline');
    return asUser(pg, USER, () => rpc(pg, 'sync_list_conflicts', []));
  },
  async resolve(id, r) {
    const { deviceId } = await getConfig();
    await asUser(pg, USER, () => rpc(pg, 'sync_resolve_conflict', [id, r.choice, deviceId]));
  },
  async status() {
    return asUser(pg, USER, () => rpc(pg, 'sync_status', []));
  },
};

interface Device {
  name: string;
  db: AlineDB;
  id: string;
}

async function newDevice(name: string, id: string): Promise<Device> {
  const d = new AlineDB(`dev-${name}-${Math.random()}`);
  __setDb(d);
  await d.open();
  return { name, db: d, id };
}

/** Makes `d` the current device (the app has exactly one database per browser profile). */
function switchTo(d: Device) {
  __setDb(d.db);
}

async function link(d: Device) {
  switchTo(d);
  await asUser(pg, USER, () => pg.query('insert into public.devices (id, name) values ($1, $2)', [d.id, d.name]));
  await patchConfig({ enabled: true, initialDone: false, deviceId: d.id, deviceName: d.name, serverId: USER, cursor: 0, status: 'connecting' });
}

async function sync(d: Device) {
  switchTo(d);
  await runSync(true);
}

beforeEach(async () => {
  pg = await createDb();
  await addUser(pg, USER);
  setRemoteForTests(pgRemote);
  offline = false;
}, 60_000);

afterEach(() => setRemoteForTests(null));

describe('two devices, one account', () => {
  it('phone creates a task, computer sees it, completes it, phone updates', async () => {
    const phone = await newDevice('iPhone', '20000000-0000-4000-8000-000000000001');
    const t = await createTask({ title: 'Steuererklärung' });
    await link(phone);
    expect((await assessInitial()).kind).toBe('upload');
    await startUpload();
    await sync(phone);
    expect((await getConfig()).status).toBe('up-to-date');

    const mac = await newDevice('Mac', '20000000-0000-4000-8000-000000000002');
    await link(mac);
    const a = await assessInitial();
    expect(a.kind).toBe('download');
    await startMerge();
    await sync(mac);
    expect((await db.tasks.get(t.id))?.title).toBe('Steuererklärung');

    await setTaskStatus(t.id, true);
    await sync(mac);
    await sync(phone);
    expect((await db.tasks.get(t.id))?.status).toBe('done');
    expect(await db.tasks.count()).toBe(1);
  });

  it('merges two independent datasets without duplicates and keeps both versions of a differing record', async () => {
    const phone = await newDevice('iPhone', '20000000-0000-4000-8000-000000000001');
    await ensureDefaultCategories();
    const phoneTask = await createTask({ title: 'Vom Handy' });
    await link(phone);
    await startUpload();
    await sync(phone);

    switchTo(phone);
    const shared = (await db.tasks.get(phoneTask.id))!;
    const mac = await newDevice('Mac', '20000000-0000-4000-8000-000000000002');
    await ensureDefaultCategories(); // same deterministic IDs as on the phone
    const macNote = await createNote({ title: 'Vom Mac', body: 'Text' });
    const macTask = await createTask({ title: 'Vom Mac' });
    // The same record (same ID, e.g. restored from an old backup) edited differently on the Mac.
    await db.tasks.put({ ...shared, title: 'Vom Handy (Mac-Fassung)', updatedAt: shared.updatedAt + 1 });
    await link(mac);
    expect((await assessInitial()).kind).toBe('both-have-data');
    const plan = await startMerge(true);
    expect(plan).toMatchObject({ download: 0, differing: 1, upload: 2 });
    expect(plan.identical).toBeGreaterThan(5); // default categories
    expect(await db.syncOutbox.count()).toBe(0); // dry run changes nothing
    await startMerge();
    await sync(mac);
    await sync(phone);

    for (const d of [phone, mac]) {
      switchTo(d);
      expect((await db.tasks.toArray()).map((x) => x.title).sort()).toEqual(['Vom Handy', 'Vom Mac']);
      // The differing version is not lost: it waits in a conflict for the user's decision.
      const c = await db.syncConflicts.toArray();
      expect(c.map((x) => x.fields.title)).toEqual([{ server: 'Vom Handy', device: 'Vom Handy (Mac-Fassung)', base: { $unset: true } }]);
      expect(await db.notes.get(macNote.id)).toBeTruthy();
      const cats = await db.categories.toArray();
      expect(new Set(cats.map((c) => c.name)).size).toBe(cats.length); // no duplicate categories
    }
    switchTo(mac);
    expect(await db.tasks.get(phoneTask.id)).toBeTruthy();
    expect(await db.tasks.get(macTask.id)).toBeTruthy();
  });

  it('queues changes offline and delivers them after reconnecting', async () => {
    const phone = await newDevice('iPhone', '20000000-0000-4000-8000-000000000001');
    await link(phone);
    await startUpload();
    await sync(phone);
    const mac = await newDevice('Mac', '20000000-0000-4000-8000-000000000002');
    await link(mac);
    await startMerge();
    await sync(mac);

    switchTo(phone);
    offline = true;
    const t = await createTask({ title: 'Offline erstellt' });
    await sync(phone);
    expect((await getConfig()).status).toBe('offline');
    expect(await db.syncOutbox.count()).toBe(1);

    offline = false;
    await sync(phone);
    expect(await db.syncOutbox.count()).toBe(0);
    await sync(mac);
    expect((await db.tasks.get(t.id))?.title).toBe('Offline erstellt');
  });

  it('reports a genuine conflict and keeps both versions until the user decides', async () => {
    const phone = await newDevice('iPhone', '20000000-0000-4000-8000-000000000001');
    const n = await createNote({ title: 'Plan', body: 'v0' });
    await link(phone);
    await startUpload();
    await sync(phone);
    const mac = await newDevice('Mac', '20000000-0000-4000-8000-000000000002');
    await link(mac);
    await startMerge();
    await sync(mac);

    switchTo(phone);
    await saveNote(n.id, (await db.notes.get(n.id))!.rev, { body: 'Handy-Fassung' });
    switchTo(mac);
    await saveNote(n.id, (await db.notes.get(n.id))!.rev, { body: 'Mac-Fassung' });
    await sync(phone);
    await sync(mac);

    expect((await db.notes.get(n.id))?.body).toBe('Handy-Fassung'); // first one stays until decided
    const conflicts = await db.syncConflicts.toArray();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.fields.body).toMatchObject({ server: 'Handy-Fassung', device: 'Mac-Fassung' });
    expect((await getConfig()).status).toBe('conflicts');

    await pgRemote.resolve(conflicts[0]!.id, { choice: 'device' });
    await sync(mac);
    await sync(phone);
    expect((await db.notes.get(n.id))?.body).toBe('Mac-Fassung');
    switchTo(mac);
    expect(await db.syncConflicts.count()).toBe(0);
  });

  it('propagates deletions and independent field edits', async () => {
    const phone = await newDevice('iPhone', '20000000-0000-4000-8000-000000000001');
    const keep = await createTask({ title: 'Bleibt' });
    const drop = await createTask({ title: 'Weg' });
    await link(phone);
    await startUpload();
    await sync(phone);
    const mac = await newDevice('Mac', '20000000-0000-4000-8000-000000000002');
    await link(mac);
    await startMerge();
    await sync(mac);

    await deleteTasks([drop.id]);
    await updateTask(keep.id, { priority: 'high' });
    switchTo(phone);
    await updateTask(keep.id, { title: 'Bleibt (umbenannt)' });
    await sync(mac);
    await sync(phone);
    await sync(mac);
    for (const d of [phone, mac]) {
      switchTo(d);
      expect(await db.tasks.get(drop.id)).toBeUndefined();
      expect(await db.tasks.get(keep.id)).toMatchObject({ title: 'Bleibt (umbenannt)', priority: 'high' });
    }
  });
});
