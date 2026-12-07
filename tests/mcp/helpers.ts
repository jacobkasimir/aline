/** Test setup for MCP tools: PGlite database, a Claude store, an "app" device and `call(name, args)`. */
import { z } from 'zod';
import { createOp } from '../../supabase/functions/mcp/lib/ops.ts';
import type { Store } from '../../supabase/functions/mcp/lib/store.ts';
import type { ToolDef } from '../../supabase/functions/mcp/lib/tools/types.ts';
import type { FieldMap, OpResult, SyncOp } from '../../shared/sync/protocol.ts';
import type { SyncTable } from '../../shared/sync/schema.ts';
import { addUser, asUser, createDb, rpc, type Db } from '../sql/db';
import { pgliteStore } from './pgliteStore';

export const USER = '00000000-0000-4000-8000-00000000000a';
const APP_DEVICE = '10000000-0000-4000-8000-0000000000a1';
export const CLIENT = 'client-1';

export interface Env {
  db: Db;
  store: Store;
  /** Runs a tool like the MCP server would: validates and defaults the arguments, then runs it. */
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Writes through the app's device (no OAuth client claim): creates records. */
  seed(table: SyncTable, id: string, data: FieldMap): Promise<void>;
  /** Pushes ops from the app's device. */
  appPush(ops: SyncOp[]): Promise<OpResult[]>;
  /** Server row of an entity, tombstones included. */
  row(table: SyncTable, id: string): Promise<{ rev: number; deleted: boolean; data: FieldMap } | null>;
}

let seq = 0;

export async function createEnv(tools: ToolDef[]): Promise<Env> {
  const db = await createDb();
  await addUser(db, USER);
  let n = 0;
  let clock = 1_000_000;
  const store = pgliteStore(db, USER, CLIENT, () => `20000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, () => (clock += 1000));
  const asApp = <T>(fn: () => Promise<T>) => asUser(db, USER, fn);
  await asApp(() => db.query('insert into public.devices (id, name) values ($1, $2)', [APP_DEVICE, 'Mac']));
  const appPush = (ops: SyncOp[]) => asApp(async () => (await rpc<{ results: OpResult[] }>(db, 'sync_push', [APP_DEVICE, ops])).results);
  return {
    db,
    store,
    async call(name, args = {}) {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`unknown tool ${name}`);
      return tool.run(z.object(tool.input).parse(args), store);
    },
    async seed(table, id, data) {
      const [r] = await appPush([createOp(table, id, { id, createdAt: 1, updatedAt: 1, ...data }, `app-seed-${String(++seq).padStart(6, '0')}`, 1)]);
      if (r!.status === 'rejected') throw new Error(`seed ${table}/${id}: ${r!.reason}`);
    },
    appPush,
    row: (table, id) => asApp(async () => (await db.query<{ rev: number; deleted: boolean; data: FieldMap }>(
      'select rev, deleted, data from public.sync_entities where tbl = $1 and id = $2', [table, id])).rows[0] ?? null),
  };
}
