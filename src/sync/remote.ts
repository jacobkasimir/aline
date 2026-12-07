/**
 * Cloud transport for the sync engine: Postgres functions in Supabase, called with the
 * signed-in user's JWT (Row Level Security applies to every statement).
 * See supabase/migrations/*_sync.sql. The protocol types are unchanged from the former
 * self-hosted server, so the engine, outbox and conflict rules did not change.
 */
import type { PostgrestError } from '@supabase/supabase-js';
import type { ConflictResolution, PullResponse, PushResponse, SyncConflict, SyncOp, SyncStatusResponse } from '../../shared/sync/protocol.ts';
import { getClient } from '../cloud/client';
import { ApiError } from './errors';
import { getConfig } from './state';

export interface Remote {
  push(ops: SyncOp[]): Promise<PushResponse>;
  pull(since: number, limit?: number): Promise<PullResponse>;
  conflicts(): Promise<SyncConflict[]>;
  resolve(id: string, resolution: ConflictResolution): Promise<void>;
  status(): Promise<Pick<SyncStatusResponse, 'entityCount' | 'lastRev' | 'conflicts'>>;
}

/** Maps Supabase/PostgREST failures onto the codes the engine understands. Never includes payloads. */
export function toApiError(error: Pick<PostgrestError, 'message' | 'code'> | null | undefined, status: number): ApiError {
  const msg = error?.message ?? '';
  const code = error?.code ?? '';
  if (status === 0 || /Failed to fetch|NetworkError|Load failed|network/i.test(msg)) {
    return new ApiError(0, typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'network');
  }
  if (msg === 'revoked') return new ApiError(403, 'revoked');
  if (msg === 'cursor-expired') return new ApiError(400, 'cursor-expired');
  if (msg === 'invalid-request') return new ApiError(400, 'invalid-request');
  if (status === 401 || code === '28000' || code.startsWith('PGRST30') || msg === 'unauthenticated') return new ApiError(401, 'unauthenticated');
  // The project exists but the migrations were not applied (function unknown).
  if (code === 'PGRST202' || code === '42883') return new ApiError(404, 'no-server');
  if (status === 429) return new ApiError(429, 'rate-limited');
  return new ApiError(status || 500, 'server-error');
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const client = await getClient();
  const { data: session } = await client.auth.getSession();
  if (!session.session) throw new ApiError(401, 'unauthenticated');
  let res: { data: unknown; error: PostgrestError | null; status: number };
  try {
    res = await client.rpc(fn, args);
  } catch {
    throw new ApiError(0, navigator.onLine === false ? 'offline' : 'network');
  }
  if (res.error) throw toApiError(res.error, res.status);
  return res.data as T;
}

async function deviceId(): Promise<string> {
  const cfg = await getConfig();
  if (!cfg.deviceId) throw new ApiError(403, 'revoked');
  return cfg.deviceId;
}

export const supabaseRemote: Remote = {
  async push(ops) {
    return call<PushResponse>('sync_push', { p_device: await deviceId(), p_ops: ops });
  },
  pull(since, limit = 500) {
    return call<PullResponse>('sync_pull', { p_since: since, p_limit: limit });
  },
  conflicts() {
    return call<SyncConflict[]>('sync_list_conflicts', {});
  },
  async resolve(id, resolution) {
    const r = await call<string>('sync_resolve_conflict', { p_conflict: id, p_choice: resolution.choice, p_device: await deviceId() });
    if (r !== 'ok' && r !== 'not-found') throw new ApiError(400, r);
  },
  status() {
    return call<Pick<SyncStatusResponse, 'entityCount' | 'lastRev' | 'conflicts'>>('sync_status', {});
  },
};

let current: Remote = supabaseRemote;
/** The active transport (replaceable in tests). */
export const remote = (): Remote => current;
export function setRemoteForTests(r: Remote | null) {
  current = r ?? supabaseRemote;
}
