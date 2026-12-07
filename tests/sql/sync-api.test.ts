// @vitest-environment node
/**
 * The cloud sync API as the PWA uses it (PostgREST RPC with the user's JWT), against the real
 * migrations: data isolation (RLS), idempotent retries, incremental pulls, conflicts, device
 * revocation, tombstone pruning and the Web Push dispatcher's claim/report cycle.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpResult, PullResponse, SyncConflict, SyncOp } from '../../shared/sync/protocol.ts';
import { UNSET } from '../../shared/sync/protocol.ts';
import { addUser, asUser, createDb, rpc, type Db } from './db';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const DEV_A1 = '10000000-0000-4000-8000-0000000000a1';
const DEV_A2 = '10000000-0000-4000-8000-0000000000a2';
const DEV_B1 = '10000000-0000-4000-8000-0000000000b1';

let db: Db;
let n = 0;
const opId = () => `op-${String(++n).padStart(8, '0')}`;

function put(id: string, fields: Record<string, unknown>, base: Record<string, unknown>, baseRev: number | null, table: SyncOp['table'] = 'tasks'): SyncOp {
  return { opId: opId(), protocol: 1, table, id, kind: 'put', fields, base, snapshot: { ...fields }, baseRev, clientTime: Date.now() };
}
const create = (id: string, data: Record<string, unknown>, table: SyncOp['table'] = 'tasks') =>
  put(id, data, Object.fromEntries(Object.keys(data).map((k) => [k, UNSET])), null, table);

const push = (uid: string, device: string, ops: SyncOp[]) => asUser(db, uid, () => rpc<{ results: OpResult[] }>(db, 'sync_push', [device, ops]));
const pull = (uid: string, since = 0, limit = 500) => asUser(db, uid, () => rpc<PullResponse>(db, 'sync_pull', [since, limit]));

async function registerDevice(uid: string, id: string, name: string) {
  await asUser(db, uid, () => db.query('insert into public.devices (id, name) values ($1, $2)', [id, name]));
}

beforeEach(async () => {
  db = await createDb();
  await addUser(db, A);
  await addUser(db, B);
  await registerDevice(A, DEV_A1, 'Mac');
  await registerDevice(A, DEV_A2, 'iPhone');
  await registerDevice(B, DEV_B1, 'Pixel');
}, 60_000);

describe('data isolation (RLS)', () => {
  it('a user only ever sees their own records', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'Steuer', amountMinor: 1200 })]);
    expect((await pull(A)).changes).toHaveLength(1);
    expect((await pull(B)).changes).toHaveLength(0);
    const direct = await asUser(db, B, () => db.query('select * from public.sync_entities'));
    expect(direct.rows).toHaveLength(0);
    expect((await asUser(db, B, () => db.query('select * from public.devices'))).rows).toHaveLength(1);
  });

  it('cannot write records into another account', async () => {
    await expect(asUser(db, B, () => db.query(`insert into public.sync_entities (user_id, tbl, id, data) values ($1, 'tasks', 'x', '{}')`, [A]))).rejects.toThrow(/forbidden|row-level security/);
    await expect(asUser(db, B, () => db.query(`insert into public.devices (id, user_id, name) values (gen_random_uuid(), $1, 'evil')`, [A]))).rejects.toThrow(/row-level security/);
    // Another user's device id cannot be used to push.
    await expect(push(B, DEV_A1, [create('t1', { title: 'x' })])).rejects.toThrow(/revoked/);
  });

  it('cannot update or delete another account’s records', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'mine' })]);
    const upd = await asUser(db, B, () => db.query(`update public.sync_entities set data = '{"title":"hacked"}' where id = 't1'`));
    expect(upd.affectedRows ?? 0).toBe(0);
    await expect(asUser(db, B, () => db.query(`delete from public.sync_entities where id = 't1'`))).rejects.toThrow(/permission denied/);
    expect((await pull(A)).changes[0]!.data).toEqual({ title: 'mine' });
  });

  it('gives anonymous callers nothing', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'x' })]);
    await expect(asUser(db, null, () => db.query('select * from public.sync_entities'))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, null, () => rpc(db, 'sync_pull', [0, 10]))).rejects.toThrow(/permission denied/);
  });

  it('keeps privileged functions away from signed-in users', async () => {
    await expect(asUser(db, A, () => rpc(db, 'push_claim_due', [10]))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, () => rpc(db, 'sync_prune_tombstones', [0]))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, () => db.query('update public.sync_state set last_rev = 0'))).rejects.toThrow(/permission denied/);
  });
});

describe('push / pull', () => {
  it('assigns increasing revisions and pulls incrementally in pages', async () => {
    const r = await push(A, DEV_A1, [create('t1', { title: 'a' }), create('t2', { title: 'b' }), create('t3', { title: 'c' })]);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied']);
    expect(r.results.map((x) => x.rev)).toEqual([1, 2, 3]);
    const p1 = await pull(A, 0, 2);
    expect(p1).toMatchObject({ cursor: 2, more: true });
    const p2 = await pull(A, p1.cursor, 2);
    expect(p2).toMatchObject({ cursor: 3, more: false });
    expect(p2.changes.map((c) => c.id)).toEqual(['t3']);
    expect((await pull(A, 3)).changes).toEqual([]);
  });

  it('is idempotent: a retried operation applies once and replays its result', async () => {
    const op = create('tx1', { amountMinor: 5000, currency: 'EUR' }, 'transactions');
    const first = await push(A, DEV_A1, [op]);
    const again = await push(A, DEV_A1, [op]);
    expect(again.results[0]).toEqual({ ...first.results[0], status: 'duplicate' });
    expect((await pull(A)).changes).toHaveLength(1);
  });

  it('merges independent field changes from two devices', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'A', priority: 'low' })]);
    await push(A, DEV_A1, [put('t1', { title: 'B' }, { title: 'A' }, 1)]);
    const r = await push(A, DEV_A2, [put('t1', { priority: 'high' }, { priority: 'low' }, 1)]);
    expect(r.results[0]!.status).toBe('applied');
    expect((await pull(A)).changes[0]!.data).toEqual({ title: 'B', priority: 'high' });
  });

  it('records a conflict for the same field and lets the user pick the device version', async () => {
    await push(A, DEV_A1, [create('n1', { body: 'v0' }, 'notes')]);
    await push(A, DEV_A1, [put('n1', { body: 'Mac' }, { body: 'v0' }, 1, 'notes')]);
    const r = await push(A, DEV_A2, [put('n1', { body: 'iPhone' }, { body: 'v0' }, 1, 'notes')]);
    expect(r.results[0]).toMatchObject({ status: 'conflict', conflictIds: [expect.any(String)] });
    const list = await asUser(db, A, () => rpc<SyncConflict[]>(db, 'sync_list_conflicts', []));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ table: 'notes', entityId: 'n1', kind: 'field', deviceName: 'iPhone', fields: { body: { server: 'Mac', device: 'iPhone', base: 'v0' } } });
    expect((await pull(A)).changes[0]!.data).toEqual({ body: 'Mac' });
    expect(await asUser(db, A, () => rpc(db, 'sync_resolve_conflict', [list[0]!.id, 'device', DEV_A2]))).toBe('ok');
    expect((await pull(A)).changes[0]!.data).toEqual({ body: 'iPhone' });
    expect(await asUser(db, A, () => rpc(db, 'sync_list_conflicts', []))).toEqual([]);
    // Other users cannot resolve it.
    expect(await asUser(db, B, () => rpc(db, 'sync_resolve_conflict', [list[0]!.id, 'server', DEV_B1]))).toBe('not-found');
  });

  it('keeps an edited version when another device deletes it, and can restore it', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'v1' })]);
    await push(A, DEV_A1, [put('t1', { title: 'v2' }, { title: 'v1' }, 1)]);
    const r = await push(A, DEV_A2, [{ opId: opId(), protocol: 1, table: 'tasks', id: 't1', kind: 'delete', baseRev: 1, clientTime: 0 }]);
    expect(r.results[0]!.status).toBe('conflict');
    expect((await pull(A)).changes[0]).toMatchObject({ id: 't1', deleted: true });
    const [c] = await asUser(db, A, () => rpc<SyncConflict[]>(db, 'sync_list_conflicts', []));
    expect(c).toMatchObject({ kind: 'delete-edit', snapshot: { title: 'v2' } });
    await asUser(db, A, () => rpc(db, 'sync_resolve_conflict', [c!.id, 'restore', DEV_A1]));
    expect((await pull(A)).changes[0]).toMatchObject({ id: 't1', deleted: false, data: { title: 'v2' } });
  });

  it('rejects malformed operations without failing the batch', async () => {
    const good = create('t1', { title: 'ok' });
    const r = await push(A, DEV_A1, [{ ...good, table: 'nope' } as unknown as SyncOp, good, { ...create('t2', {}), protocol: 2 } as unknown as SyncOp]);
    expect(r.results.map((x) => [x.status, x.reason])).toEqual([['rejected', 'table'], ['applied', undefined], ['rejected', 'protocol']]);
  });

  it('refuses a removed device (revocation)', async () => {
    await push(A, DEV_A2, [create('t1', { title: 'x' })]);
    await asUser(db, A, () => db.query('delete from public.devices where id = $1', [DEV_A2]));
    await expect(push(A, DEV_A2, [create('t2', { title: 'y' })])).rejects.toThrow(/revoked/);
  });

  it('expires old cursors after tombstones were pruned', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'x' }), create('t2', { title: 'y' })]);
    await push(A, DEV_A1, [{ opId: opId(), protocol: 1, table: 'tasks', id: 't1', kind: 'delete', baseRev: 1, clientTime: 0 }]);
    // Backdate the tombstone (the revision trigger would otherwise stamp now()).
    await db.exec(`alter table public.sync_entities disable trigger sync_entities_rev; update public.sync_entities set updated_at = now() - interval '200 days' where deleted; alter table public.sync_entities enable trigger sync_entities_rev;`);
    expect(await asUser(db, null, () => rpc(db, 'sync_prune_tombstones', [180]), 'service_role')).toBe(1);
    await expect(pull(A, 1)).rejects.toThrow(/cursor-expired/);
    expect((await pull(A, 0)).changes.map((c) => c.id)).toEqual(['t2']);
    expect((await asUser(db, A, () => rpc<{ entityCount: number }>(db, 'sync_status', []))).entityCount).toBe(1);
  });

  it('deleting an account removes all of its data', async () => {
    await push(A, DEV_A1, [create('t1', { title: 'x' })]);
    await db.query('delete from auth.users where id = $1', [A]);
    const left = await db.query<{ n: number }>(`select (select count(*) from public.sync_entities)::int + (select count(*) from public.devices where user_id = $1)::int + (select count(*) from public.sync_ops)::int as n`, [A]);
    expect(left.rows[0]!.n).toBe(0);
  });
});

describe('Web Push dispatcher', () => {
  const minute = 60_000;
  const reminder = (id: string, dueMs: number, extra: Record<string, unknown> = {}) =>
    create(id, { title: `Erinnerung ${id}`, status: 'active', nextAt: dueMs, date: '2026-12-07', time: '08:00', timeZone: 'Europe/Berlin', ...extra }, 'reminders');

  async function subscribe(uid: string, device: string, endpoint: string) {
    await asUser(db, uid, () => db.query('insert into public.push_subscriptions (device_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)', [device, endpoint, 'p'.repeat(87), 'a'.repeat(22)]));
  }
  const claim = () => asUser(db, null, () => rpc<{ userId: string; reminderId: string; dueAt: number; subscriptions: { id: string }[] }[]>(db, 'push_claim_due', [100]), 'service_role');

  it('claims each due occurrence once, for subscribed users only', async () => {
    const now = Date.now();
    await push(A, DEV_A1, [reminder('r1', now - minute), reminder('r2', now + 60 * minute), reminder('r3', now - 3 * 86_400_000)]);
    await push(B, DEV_B1, [reminder('rb', now - minute)]);
    await subscribe(A, DEV_A1, 'https://push.example/a1');
    const first = await claim();
    expect(first.map((c) => c.reminderId)).toEqual(['r1']); // not future, not older than 24 h, not B (no subscription)
    expect(first[0]!.subscriptions).toHaveLength(1);
    expect(await claim()).toEqual([]); // claimed: not sent twice
    await asUser(db, null, () => rpc(db, 'push_report', [[{ userId: A, reminderId: 'r1', dueAt: first[0]!.dueAt, sent: true, okSubscriptions: [first[0]!.subscriptions[0]!.id] }]]), 'service_role');
    const st = await db.query<{ status: string }>(`select status from public.notification_deliveries where reminder_id = 'r1'`);
    expect(st.rows[0]!.status).toBe('sent');
    expect(await claim()).toEqual([]);
  });

  it('notifies again after a snooze, skips reminders that were completed', async () => {
    const now = Date.now();
    await push(A, DEV_A1, [reminder('r1', now - 5 * minute), reminder('r2', now - 5 * minute)]);
    await subscribe(A, DEV_A1, 'https://push.example/a1');
    const claimed = await claim();
    expect(claimed.map((c) => c.reminderId).sort()).toEqual(['r1', 'r2']);
    // r1 was delivered; r2 is still "in flight" (e.g. the dispatcher crashed before reporting).
    await asUser(db, null, () => rpc(db, 'push_report', [[{ userId: A, reminderId: 'r1', dueAt: now - 5 * minute, sent: true }]]), 'service_role');
    expect(await claim()).toEqual([]);
    // r1 snoozed (new due instant) → a second delivery; r2 completed in the meantime → skipped, never retried.
    await push(A, DEV_A1, [put('r1', { snoozedUntil: now - minute }, { snoozedUntil: UNSET }, null, 'reminders'), put('r2', { status: 'done' }, { status: 'active' }, null, 'reminders')]);
    const again = await claim();
    expect(again.map((c) => [c.reminderId, c.dueAt])).toEqual([['r1', now - minute]]);
    const r2 = await db.query<{ status: string }>(`select status from public.notification_deliveries where reminder_id = 'r2'`);
    expect(r2.rows[0]!.status).toBe('skipped');
  });

  it('respects quiet hours and the account-wide switch', async () => {
    const now = Date.now();
    await push(A, DEV_A1, [reminder('r1', now - minute)]);
    await subscribe(A, DEV_A1, 'https://push.example/a1');
    const hour = new Date().getUTCHours();
    const start = `${String(hour).padStart(2, '0')}:00`;
    const end = `${String((hour + 1) % 24).padStart(2, '0')}:00`;
    await asUser(db, A, () => db.query('insert into public.notification_settings (quiet_hours_enabled, quiet_start, quiet_end, time_zone) values (true, $1, $2, $3)', [start, end, 'UTC']));
    expect(await claim()).toEqual([]);
    await asUser(db, A, () => db.query('update public.notification_settings set quiet_hours_enabled = false, push_enabled = false'));
    expect(await claim()).toEqual([]);
    await asUser(db, A, () => db.query('update public.notification_settings set push_enabled = true'));
    expect((await claim()).map((c) => c.reminderId)).toEqual(['r1']);
  });

  it('rejects unknown time zones and foreign devices for subscriptions', async () => {
    await expect(asUser(db, A, () => db.query(`insert into public.notification_settings (time_zone) values ('Mars/Olympus')`))).rejects.toThrow(/time zone/);
    await expect(subscribe(A, DEV_B1, 'https://push.example/x')).rejects.toThrow(/row-level security/);
  });

  it('removes subscriptions the push service reports as gone', async () => {
    const now = Date.now();
    await push(A, DEV_A1, [reminder('r1', now - minute)]);
    await subscribe(A, DEV_A1, 'https://push.example/a1');
    const [c] = await claim();
    await asUser(db, null, () => rpc(db, 'push_report', [[{ userId: A, reminderId: 'r1', dueAt: c!.dueAt, sent: false, error: 'gone', goneSubscriptions: [c!.subscriptions[0]!.id] }]]), 'service_role');
    expect((await asUser(db, A, () => db.query('select * from public.push_subscriptions'))).rows).toHaveLength(0);
  });
});
