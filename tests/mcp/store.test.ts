import { beforeEach, describe, expect, it } from 'vitest';
import { createOp } from '../../supabase/functions/mcp/lib/ops.ts';
import { createStore, ToolError, type Store, type StoreIo } from '../../supabase/functions/mcp/lib/store.ts';
import type { OpResult } from '../../shared/sync/protocol.ts';
import { addUser, asUser, createDb, type Db } from '../sql/db';
import { pgliteStore } from './pgliteStore';

const U = '00000000-0000-4000-8000-00000000000a';
const CLIENT = 'client-1';
let db: Db;
let store: Store;
const asApp = <T>(fn: () => Promise<T>) => asUser(db, U, fn);
const devices = () => asApp(() => db.query<{ name: string; oauth_client_id: string }>('select name, oauth_client_id from public.devices'));
const task = (id: string, extra: Record<string, unknown> = {}) =>
  createOp('tasks', id, { id, title: `T ${id}`, status: 'open', createdAt: 1, updatedAt: 1, ...extra }, `mcp-op-${id}`, 1);

beforeEach(async () => {
  db = await createDb();
  await addUser(db, U);
  store = pgliteStore(db, U, CLIENT);
});

describe('store', () => {
  it('ensures one Claude device', async () => {
    await store.push([task('a')]);
    await store.push([task('b')]);
    const d = await devices();
    expect(d.rows).toEqual([{ name: 'Claude', oauth_client_id: CLIENT }]);
  });

  it('push applies ops', async () => {
    const res = await store.push([task('a')]);
    expect(res[0]!.status).toBe('applied');
    const e = await store.get('tasks', 'a');
    expect(e?.data).toMatchObject({ title: 'T a' });
    expect(await store.get('tasks', 'zzz')).toBeNull();
  });

  it('push splits into chunks of 200', async () => {
    const ops = Array.from({ length: 250 }, (_, i) => task(`t${i}`));
    const res = await store.push(ops);
    expect(res).toHaveLength(250);
    expect(res.every((r) => r.status === 'applied')).toBe(true);
    expect(await store.list('tasks')).toHaveLength(250);
  });

  it('list skips tombstones', async () => {
    await store.push([task('a'), task('b')]);
    await store.push([{ opId: 'mcp-del-a', protocol: 1, table: 'tasks', id: 'a', kind: 'delete', baseRev: 1, clientTime: 1 }]);
    const l = await store.list('tasks');
    expect(l.map((e) => e.id)).toEqual(['b']);
  });

  it('list pages beyond 1000 rows', async () => {
    await asApp(() => db.query(
      `insert into public.sync_entities (user_id, tbl, id, data) select $1, 'tasks', 'n' || g, jsonb_build_object('title', 'x' || g) from generate_series(1, 1205) g`,
      [U],
    ));
    expect(await store.list('tasks')).toHaveLength(1205);
  });

  it('finance list is empty for Claude', async () => {
    await asApp(() => db.query(`insert into public.sync_entities (user_id, tbl, id, data) values ($1, 'transactions', 'tx1', '{"title":"x"}')`, [U]));
    expect(await store.list('transactions')).toEqual([]);
    expect(await store.get('transactions', 'tx1')).toBeNull();
  });

  it('push rejected op becomes ToolError', async () => {
    const bad = { ...task('a'), protocol: 99 } as never;
    await expect(store.push([bad])).rejects.toThrow(ToolError);
    await expect(store.push([bad])).rejects.toThrow(/sync rejected: /);
  });

  it('createTransaction creates and rejects wrong tables', async () => {
    const op = createOp('transactions', 'tx1', { id: 'tx1', amountMinor: 500, title: 'Kaffee', createdAt: 1, updatedAt: 1 }, 'mcp-op-tx1', 1);
    expect((await store.createTransaction(op)).status).toBe('applied');
    await expect(store.createTransaction(task('x'))).rejects.toThrow(ToolError);
  });

  it('revoked device is recreated', async () => {
    await store.push([task('a')]);
    await asApp(() => db.query('delete from public.devices'));
    const res = await store.push([task('b')]);
    expect(res[0]!.status).toBe('applied');
    expect((await devices()).rows).toHaveLength(1);
  });
});

describe('store push chunks', () => {
  it('a rejected op in chunk 1 stops chunk 2', async () => {
    const chunks: number[] = [];
    const io: StoreIo = {
      readPage: async () => [],
      readOne: async () => null,
      findDevice: async () => 'dev',
      insertDevice: async () => true,
      syncPush: async (_d, ops) => {
        chunks.push(ops.length);
        return ops.map((o, i) => ({ opId: o.opId, status: chunks.length === 1 && i === 5 ? 'rejected' : 'applied', reason: 'invalid' }) as OpResult);
      },
      createTransaction: async () => { throw new Error('unused'); },
    };
    const s = createStore(io);
    const ops = Array.from({ length: 250 }, (_, i) => task(`t${i}`));
    await expect(s.push(ops)).rejects.toThrow(new ToolError('sync rejected: invalid'));
    expect(chunks).toEqual([200]);
  });
});
