/**
 * Storage for the MCP connector: reads entities and pushes sync ops as the "Claude" device.
 * Runs in Deno and Node. `createStore` holds the logic; the I/O is injected (Supabase here, PGlite in tests).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAX_PUSH_OPS, type FieldMap, type OpResult, type SyncOp } from '../../../../shared/sync/protocol.ts';
import type { SyncTable } from '../../../../shared/sync/schema.ts';
import type { Entity } from './ops.ts';

export class ToolError extends Error {}

export interface Store {
  /** Only entities that are not deleted. */
  list(table: SyncTable): Promise<Entity[]>;
  get(table: SyncTable, id: string): Promise<Entity | null>;
  /** Creates the Claude device if needed. */
  push(ops: SyncOp[]): Promise<OpResult[]>;
  createTransaction(op: SyncOp): Promise<OpResult>;
  newId(): string;
  now(): number;
}

export const PAGE_SIZE = 1000;

export type EntityRow = { id: string; rev: number | string; data: FieldMap };

/** Low-level operations; every call runs with the Claude token (RLS applies). */
export interface StoreIo {
  /** Non-deleted rows of one table ordered by id, `from` inclusive, at most PAGE_SIZE. */
  readPage(table: SyncTable, from: number): Promise<EntityRow[]>;
  readOne(table: SyncTable, id: string): Promise<EntityRow | null>;
  findDevice(): Promise<string | null>;
  /** Inserts the device; returns false on a unique violation. */
  insertDevice(id: string): Promise<boolean>;
  syncPush(device: string, ops: SyncOp[]): Promise<OpResult[]>;
  createTransaction(device: string, op: SyncOp): Promise<OpResult>;
}

const toEntity = (r: EntityRow): Entity => ({ id: r.id, rev: Number(r.rev), data: r.data });
const isRevoked = (e: unknown) => /revoked/i.test(e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e));

function check(r: OpResult): OpResult {
  if (r.status === 'rejected') throw new ToolError(`sync rejected: ${r.reason ?? 'unknown'}`);
  return r;
}

export function createStore(io: StoreIo, newId: () => string = () => crypto.randomUUID(), now: () => number = () => Date.now()): Store {
  let device: string | null = null;

  async function ensureDevice(): Promise<string> {
    if (device) return device;
    let id = await io.findDevice();
    if (!id) {
      const fresh = newId();
      id = (await io.insertDevice(fresh)) ? fresh : await io.findDevice();
      if (!id) throw new ToolError('could not register the Claude device');
    }
    return (device = id);
  }

  /** The device row may be removed by the user; the token stays valid, so register again once. */
  async function withDevice<T>(fn: (device: string) => Promise<T>): Promise<T> {
    try {
      return await fn(await ensureDevice());
    } catch (e) {
      if (!isRevoked(e)) throw e;
      device = null;
      return await fn(await ensureDevice());
    }
  }

  return {
    async list(table) {
      const out: Entity[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const rows = await io.readPage(table, from);
        out.push(...rows.map(toEntity));
        if (rows.length < PAGE_SIZE) return out;
      }
    },
    async get(table, id) {
      const r = await io.readOne(table, id);
      return r ? toEntity(r) : null;
    },
    async push(ops) {
      const results: OpResult[] = [];
      for (let i = 0; i < ops.length; i += MAX_PUSH_OPS) {
        const chunk = ops.slice(i, i + MAX_PUSH_OPS);
        const got = await withDevice((d) => io.syncPush(d, chunk));
        // Stop at the first rejection, before later chunks are sent.
        got.forEach(check);
        results.push(...got);
      }
      return results;
    },
    async createTransaction(op) {
      return check(await withDevice((d) => io.createTransaction(d, op)));
    },
    newId,
    now,
  };
}

function fail(what: string, e: { message: string } | null): asserts e is null {
  if (e) throw new Error(`${what}: ${e.message}`);
}

export function supabaseStore(client: SupabaseClient, clientId: string): Store {
  const io: StoreIo = {
    async readPage(table, from) {
      const { data, error } = await client.from('sync_entities').select('id, rev, data').eq('tbl', table).eq('deleted', false)
        .order('id').range(from, from + PAGE_SIZE - 1);
      fail('read', error);
      return (data ?? []) as EntityRow[];
    },
    async readOne(table, id) {
      const { data, error } = await client.from('sync_entities').select('id, rev, data').eq('tbl', table).eq('id', id).eq('deleted', false).maybeSingle();
      fail('read', error);
      return (data as EntityRow | null) ?? null;
    },
    async findDevice() {
      const { data, error } = await client.from('devices').select('id').eq('oauth_client_id', clientId).limit(1);
      fail('device lookup', error);
      return (data?.[0]?.id as string | undefined) ?? null;
    },
    async insertDevice(id) {
      const { error } = await client.from('devices').insert({ id, name: 'Claude', oauth_client_id: clientId });
      if (error && error.code !== '23505') fail('device insert', error);
      return !error;
    },
    async syncPush(device, ops) {
      const { data, error } = await client.rpc('sync_push', { p_device: device, p_ops: ops });
      fail('sync_push', error);
      return (data as { results: OpResult[] }).results;
    },
    async createTransaction(device, op) {
      const { data, error } = await client.rpc('mcp_create_transaction', { p_device: device, p_op: op });
      fail('mcp_create_transaction', error);
      return data as OpResult;
    },
  };
  return createStore(io);
}
