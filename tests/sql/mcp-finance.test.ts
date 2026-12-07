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
