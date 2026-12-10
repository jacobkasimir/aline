/** Store backed by PGlite, so the connector's read/write path runs against the real migrations and RLS. */
import { createStore, PAGE_SIZE, type EntityRow, type Store, type StoreIo } from '../../supabase/functions/mcp/lib/store.ts';
import type { OpResult } from '../../shared/sync/protocol.ts';
import { asUser, rpc, type Db } from '../sql/db';

export function pgliteStore(db: Db, uid: string, clientId: string, newId: () => string = () => crypto.randomUUID(), now: () => number = () => Date.now()): Store {
  const run = <T>(fn: () => Promise<T>) => asUser(db, uid, fn, 'authenticated', { client_id: clientId });
  const io: StoreIo = {
    // Same page limit as PostgREST's max-rows, so the paging logic is exercised.
    readPage: (table, from) => run(async () => (await db.query<EntityRow>(
      `select id, rev, data from public.sync_entities where tbl = $1 and not deleted order by id offset $2 limit $3`, [table, from, PAGE_SIZE])).rows),
    readOne: (table, id) => run(async () => (await db.query<EntityRow>(
      `select id, rev, data from public.sync_entities where tbl = $1 and id = $2 and not deleted`, [table, id])).rows[0] ?? null),
    findDevice: () => run(async () => (await db.query<{ id: string }>(`select id from public.devices where oauth_client_id = $1`, [clientId])).rows[0]?.id ?? null),
    insertDevice: (id) => run(async () => {
      try {
        await db.query(`insert into public.devices (id, name, oauth_client_id) values ($1, 'Claude', $2)`, [id, clientId]);
        return true;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') return false;
        throw e;
      }
    }),
    syncPush: (device, ops) => run(async () => (await rpc<{ results: OpResult[] }>(db, 'sync_push', [device, ops])).results),
    createTransaction: (device, op) => run(() => rpc<OpResult>(db, 'mcp_create_transaction', [device, op])),
  };
  return createStore(io, newId, now);
}
