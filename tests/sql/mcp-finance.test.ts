// @vitest-environment node
/**
 * The Claude connector's database guarantees: tokens from the OAuth server (JWT claim `client_id`)
 * never see finance rows, cannot push them, and may only create transactions through
 * `mcp_create_transaction`. Normal app sessions are unaffected.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpResult, PullResponse, SyncOp } from '../../shared/sync/protocol.ts';
import { UNSET } from '../../shared/sync/protocol.ts';
import { addUser, asUser, createDb, rpc, type Db } from './db';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const DEV_A1 = '10000000-0000-4000-8000-0000000000a1';
const DEV_C = '10000000-0000-4000-8000-0000000000c1';
const DEV_B1 = '10000000-0000-4000-8000-0000000000b1';
const CLAIMS = { client_id: 'client-1' };
const FINANCE = ['transactions', 'recurring', 'planned', 'budgets'];

let db: Db;
let n = 0;
const opId = () => `op-${String(++n).padStart(8, '0')}`;

function create(id: string, data: Record<string, unknown>, table: SyncOp['table'] = 'tasks'): SyncOp {
  return {
    opId: opId(), protocol: 1, table, id, kind: 'put', fields: data,
    base: Object.fromEntries(Object.keys(data).map((k) => [k, UNSET])),
    snapshot: { ...data }, baseRev: null, clientTime: Date.now(),
  };
}

const asApp = <T>(fn: () => Promise<T>) => asUser(db, A, fn);
const asClaude = <T>(fn: () => Promise<T>) => asUser(db, A, fn, 'authenticated', CLAIMS);
const pushApp = (ops: SyncOp[]) => asApp(() => rpc<{ results: OpResult[] }>(db, 'sync_push', [DEV_A1, ops]));
const mcpCreate = (op: SyncOp, device = DEV_C) => asClaude(() => rpc<OpResult>(db, 'mcp_create_transaction', [device, op]));
const txOp = (id: string) => create(id, { amountMinor: 500, title: 'Kaffee' }, 'transactions');

beforeEach(async () => {
  db = await createDb();
  await addUser(db, A);
  await addUser(db, B);
  await asApp(() => db.query('insert into public.devices (id, name) values ($1, $2)', [DEV_A1, 'Mac']));
  await asClaude(() => db.query('insert into public.devices (id, name, oauth_client_id) values ($1, $2, $3)', [DEV_C, 'Claude', 'client-1']));
  await asUser(db, B, () => db.query('insert into public.devices (id, name) values ($1, $2)', [DEV_B1, 'Pixel']));
  await pushApp([create('tx-1', { amountMinor: 100, title: 'Brot' }, 'transactions'), create('t-1', { title: 'Aufgabe' })]);
}, 60_000);

describe('finance lock for OAuth tokens', () => {
  it('claude cannot read finance rows', async () => {
    const r = await asClaude(() => db.query<{ tbl: string }>('select tbl from public.sync_entities'));
    const tbls = r.rows.map((x) => x.tbl);
    expect(tbls).toContain('tasks');
    expect(tbls.filter((t) => FINANCE.includes(t))).toEqual([]);
  });

  it('claude pull hides finance', async () => {
    const res = await asClaude(() => rpc<PullResponse>(db, 'sync_pull', [0, 500]));
    expect(res.changes.length).toBeGreaterThan(0);
    expect(res.changes.filter((c) => FINANCE.includes(c.table))).toEqual([]);
  });

  it('claude cannot push finance', async () => {
    const res = await asClaude(() => rpc<{ results: OpResult[] }>(db, 'sync_push', [DEV_C, [create('tx-2', { amountMinor: 1, title: 'x' }, 'transactions')]]));
    expect(res.results[0]!.status).toBe('rejected');
    const r = await asApp(() => db.query(`select 1 from public.sync_entities where id = 'tx-2'`));
    expect(r.rows).toHaveLength(0);
  });

  it('claude cannot read finance conflicts', async () => {
    await db.query(`insert into public.sync_conflicts (user_id, tbl, entity_id, kind) values ($1, 'transactions', 'tx-1', 'field')`, [A]);
    expect((await asClaude(() => db.query('select * from public.sync_conflicts'))).rows).toHaveLength(0);
    expect((await asApp(() => db.query('select * from public.sync_conflicts'))).rows).toHaveLength(1);
  });

  it('claude cannot reclassify finance conflicts with a filterless update', async () => {
    await db.query(`insert into public.sync_conflicts (user_id, tbl, entity_id, kind, snapshot) values ($1, 'transactions', 'tx-1', 'field', '{"title":"Gehalt"}')`, [A]);
    await asClaude(() => db.query(`update public.sync_conflicts set tbl = 'tasks'`));
    expect((await asClaude(() => db.query('select * from public.sync_conflicts'))).rows).toHaveLength(0);
    const r = await asApp(() => db.query<{ tbl: string }>('select tbl from public.sync_conflicts'));
    expect(r.rows.map((x) => x.tbl)).toEqual(['transactions']);
  });

  it('claude cannot insert finance conflicts', async () => {
    await expect(
      asClaude(() => db.query(`insert into public.sync_conflicts (tbl, entity_id, kind) values ('transactions', 'x', 'field')`)),
    ).rejects.toThrow(/row-level security/);
  });

  it('app token unchanged', async () => {
    for (const t of FINANCE) {
      const res = await pushApp([create(`own-${t}`, { title: t }, t as SyncOp['table'])]);
      expect(res.results[0]!.status).toBe('applied');
    }
    const r = await asApp(() => db.query<{ tbl: string }>(`select tbl from public.sync_entities where id like 'own-%'`));
    expect(r.rows.map((x) => x.tbl).sort()).toEqual([...FINANCE].sort());
  });

  it('one claude device per client', async () => {
    await expect(
      asClaude(() => db.query('insert into public.devices (id, name, oauth_client_id) values (gen_random_uuid(), $1, $2)', ['Claude 2', 'client-1'])),
    ).rejects.toThrow(/duplicate key|unique/);
  });
});

describe('mcp_create_transaction', () => {
  it('claude creates a transaction', async () => {
    const before = await asApp(() => db.query<{ last_rev: string }>('select last_rev from public.sync_state'));
    const res = await mcpCreate(txOp('tx-2'));
    expect(res.status).toBe('applied');
    expect(res.rev).toBeGreaterThan(0);
    const row = await asApp(() => db.query<{ updated_by: string }>(`select updated_by from public.sync_entities where tbl = 'transactions' and id = 'tx-2'`));
    expect(row.rows[0]!.updated_by).toBe(DEV_C);
    const after = await asApp(() => db.query<{ last_rev: string }>('select last_rev from public.sync_state'));
    expect(Number(after.rows[0]!.last_rev)).toBeGreaterThan(Number(before.rows[0]!.last_rev));
  });

  it('rejects existing id, replays duplicates', async () => {
    const res = await mcpCreate(txOp('tx-1'));
    expect(res).toMatchObject({ status: 'rejected', reason: 'exists' });
    const op = txOp('tx-3');
    expect((await mcpCreate(op)).status).toBe('applied');
    expect((await mcpCreate(op)).status).toBe('duplicate');
  });

  it('rejects other tables and app tokens', async () => {
    expect((await mcpCreate(create('t-2', { title: 'x' }, 'tasks'))).status).toBe('rejected');
    await expect(asApp(() => rpc(db, 'mcp_create_transaction', [DEV_A1, txOp('tx-4')]))).rejects.toThrow(/permission denied|forbidden|42501/i);
    const r = await asApp(() => db.query(`select 1 from public.sync_entities where id in ('t-2', 'tx-4')`));
    expect(r.rows).toHaveLength(0);
  });

  it('checks device', async () => {
    await expect(mcpCreate(txOp('tx-5'), DEV_B1)).rejects.toThrow(/revoked/);
    await expect(mcpCreate(txOp('tx-5'), '10000000-0000-4000-8000-0000000000ff')).rejects.toThrow(/revoked/);
  });
});

describe('devices for OAuth tokens', () => {
  const claudeDevices = () => asClaude(() => db.query<{ id: string }>('select id from public.devices order by id')).then((r) => r.rows.map((x) => x.id));

  it('claude sees only its own device', async () => {
    expect(await claudeDevices()).toEqual([DEV_C]);
    const app = await asApp(() => db.query<{ id: string }>('select id from public.devices order by id'));
    expect(app.rows.map((x) => x.id)).toEqual([DEV_A1, DEV_C]);
  });

  it('claude cannot rename or delete the app device', async () => {
    await asClaude(() => db.query(`update public.devices set name = 'x'`));
    await asClaude(() => db.query(`delete from public.devices where id = $1`, [DEV_A1]));
    const r = await asApp(() => db.query<{ id: string; name: string }>('select id, name from public.devices where id = $1', [DEV_A1]));
    expect(r.rows).toEqual([{ id: DEV_A1, name: 'Mac' }]);
  });

  it('claude can only insert devices for its own client', async () => {
    await expect(asClaude(() => db.query(`insert into public.devices (id, name) values (gen_random_uuid(), 'Fake')`))).rejects.toThrow(/row-level security/);
    await expect(asClaude(() => db.query(`insert into public.devices (id, name, oauth_client_id) values (gen_random_uuid(), 'Fake', 'client-2')`))).rejects.toThrow(/row-level security/);
    await asClaude(() => db.query('delete from public.devices where id = $1', [DEV_C]));
    expect(await claudeDevices()).toEqual([]);
    await asClaude(() => db.query(`insert into public.devices (id, name, oauth_client_id) values ($1, 'Claude', 'client-1')`, [DEV_C]));
    expect(await claudeDevices()).toEqual([DEV_C]);
  });

  it('claude cannot push through the app device', async () => {
    await expect(asClaude(() => rpc(db, 'sync_push', [DEV_A1, [create('t-9', { title: 'x' })]]))).rejects.toThrow(/revoked/);
  });

  it('mcp_create_transaction with the app device is refused', async () => {
    await expect(mcpCreate(txOp('tx-6'), DEV_A1)).rejects.toThrow(/revoked/);
    const r = await asApp(() => db.query(`select 1 from public.sync_entities where id = 'tx-6'`));
    expect(r.rows).toHaveLength(0);
  });

  it('a device of another OAuth client is refused', async () => {
    const other = '10000000-0000-4000-8000-0000000000c2';
    await asUser(db, A, () => db.query(`insert into public.devices (id, name, oauth_client_id) values ($1, 'Other', 'client-2')`, [other]), 'authenticated', { client_id: 'client-2' });
    await expect(mcpCreate(txOp('tx-7'), other)).rejects.toThrow(/revoked/);
  });
});

describe('finance stays hidden through the sync API', () => {
  const txRow = () => asApp(() => db.query<{ rev: string; deleted: boolean; data: Record<string, unknown> }>(
    `select rev, deleted, data from public.sync_entities where tbl = 'transactions' and id = 'tx-1'`)).then((r) => r.rows[0]!);

  async function financeConflict() {
    const r = await db.query<{ id: string }>(
      `insert into public.sync_conflicts (user_id, tbl, entity_id, kind, snapshot) values ($1, 'transactions', 'tx-1', 'delete-edit', '{"title":"Gehalt","amountMinor":999}') returning id`, [A]);
    return r.rows[0]!.id;
  }

  it('sync_list_conflicts and sync_status show no finance data', async () => {
    await financeConflict();
    const list = await asClaude(() => rpc<unknown[]>(db, 'sync_list_conflicts', []));
    expect(list).toEqual([]);
    expect(JSON.stringify(list)).not.toContain('Gehalt');
    const status = await asClaude(() => rpc<{ entityCount: number; conflicts: number }>(db, 'sync_status', []));
    expect(status.conflicts).toBe(0);
    const appStatus = await asApp(() => rpc<{ entityCount: number; conflicts: number }>(db, 'sync_status', []));
    expect(appStatus.conflicts).toBe(1);
    expect(status.entityCount).toBe(appStatus.entityCount - 1); // tx-1 is not counted for Claude
  });

  it('sync_resolve_conflict cannot restore a finance snapshot', async () => {
    const id = await financeConflict();
    await pushApp([{ opId: opId(), protocol: 1, table: 'transactions', id: 'tx-1', kind: 'delete', baseRev: Number((await txRow()).rev), clientTime: 1 } as SyncOp]);
    expect(await asClaude(() => rpc<string>(db, 'sync_resolve_conflict', [id, 'restore', DEV_C]))).toBe('not-found');
    expect((await txRow()).deleted).toBe(true);
    const c = await asApp(() => db.query<{ resolved_at: string | null }>('select resolved_at from public.sync_conflicts where id = $1', [id]));
    expect(c.rows[0]!.resolved_at).toBeNull();
  });

  it('sync_push update and delete on tx-1 leave the row unchanged', async () => {
    const before = await txRow();
    const rev = Number(before.rev);
    const update: SyncOp = {
      opId: opId(), protocol: 1, table: 'transactions', id: 'tx-1', kind: 'put',
      fields: { title: 'Gehackt' }, base: { title: 'Brot' }, snapshot: { ...before.data, title: 'Gehackt' }, baseRev: rev, clientTime: 1,
    };
    const del = { opId: opId(), protocol: 1, table: 'transactions', id: 'tx-1', kind: 'delete', baseRev: rev, clientTime: 1 } as SyncOp;
    // The row is invisible to Claude, so both ops end as a no-op (or a rejection): nothing is written, no revision leaks.
    for (const op of [update, del]) {
      const [r] = (await asClaude(() => rpc<{ results: OpResult[] }>(db, 'sync_push', [DEV_C, [op]]))).results;
      expect(['applied', 'rejected']).toContain(r!.status);
      expect(r!.rev).toBeUndefined();
      expect(await txRow()).toEqual(before);
    }
    expect((await asApp(() => db.query('select 1 from public.sync_conflicts'))).rows).toHaveLength(0);
  });
});
