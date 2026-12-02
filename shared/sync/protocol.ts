/**
 * Wire protocol between the PWA and the sync server (version 1).
 * Ordering and validity are decided by server revisions, never by client clocks.
 */
import type { SyncTable } from './schema.ts';

export const PROTOCOL_VERSION = 1;
export const PROTOCOL_HEADER = 'x-aline-protocol';
/** Required on every state-changing /api request (CSRF defence together with SameSite=Strict and the Origin check). */
export const CSRF_HEADER = 'x-aline-request';

export const MAX_PUSH_OPS = 200;
export const MAX_PULL_LIMIT = 500;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** JSON-safe marker for "field absent" (JSON has no undefined). */
export const UNSET = { $unset: true } as const;
export type Unset = typeof UNSET;
export const isUnset = (v: unknown): v is Unset => typeof v === 'object' && v !== null && (v as { $unset?: unknown }).$unset === true && Object.keys(v).length === 1;

export type FieldMap = Record<string, unknown>;

/** One local change. `opId` makes retries idempotent. */
export interface SyncOp {
  opId: string;
  protocol: typeof PROTOCOL_VERSION;
  table: SyncTable;
  id: string;
  kind: 'put' | 'delete';
  /** New values of changed fields (UNSET = removed). Absent for deletes. */
  fields?: FieldMap;
  /** Values of the same fields before the change, as this device knew them (UNSET = absent). */
  base?: FieldMap;
  /** Full record after the change (synced fields only); used to create the entity and to preserve the device version in conflicts. */
  snapshot?: FieldMap;
  /** Server revision of the entity this device last saw (null = never seen). */
  baseRev: number | null;
  /** Diagnostic only. Never used for ordering. */
  clientTime: number;
}

export type OpStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface OpResult {
  opId: string;
  status: OpStatus;
  /** Entity revision after processing (if the entity exists on the server). */
  rev?: number;
  conflictIds?: string[];
  /** Sanitised reason for 'rejected'. */
  reason?: string;
}

export interface PushRequest {
  ops: SyncOp[];
}
export interface PushResponse {
  results: OpResult[];
}

export interface Change {
  table: SyncTable;
  id: string;
  rev: number;
  deleted: boolean;
  /** Synced fields, absent when deleted. */
  data?: FieldMap;
}

export interface PullResponse {
  changes: Change[];
  /** Highest revision included; pass as `since` next time. */
  cursor: number;
  more: boolean;
}

export type ConflictKind =
  /** Both sides changed the same field differently. */
  | 'field'
  /** This device deleted the entity, another device had changed it. The other version is kept for restore. */
  | 'delete-edit'
  /** This device changed an entity that another device had deleted. The device version is kept for restore. */
  | 'edit-deleted';

export interface ConflictField {
  server: unknown;
  device: unknown;
  base: unknown;
}

export interface SyncConflict {
  id: string;
  table: SyncTable;
  entityId: string;
  kind: ConflictKind;
  fields: Record<string, ConflictField>;
  /** For delete conflicts: the version that would otherwise be lost. */
  snapshot?: FieldMap;
  deviceId: string;
  deviceName: string;
  createdAt: number;
}

export type ConflictResolution =
  | { choice: 'server' }
  | { choice: 'device' }
  | { choice: 'restore' }
  | { choice: 'discard' };

export interface HealthResponse {
  service: 'aline-sync';
  ok: true;
  protocol: number;
  serverId: string;
  serverName: string;
  setupRequired: boolean;
}

export interface SyncStatusResponse {
  deviceId: string;
  deviceName: string;
  entityCount: number;
  lastRev: number;
  conflicts: number;
}

/** Error codes returned as `{ error: code }`. */
export type ApiErrorCode =
  | 'unauthenticated'
  | 'revoked'
  | 'forbidden'
  | 'protocol-mismatch'
  | 'cursor-expired'
  | 'invalid-request'
  | 'rate-limited'
  | 'setup-done'
  | 'invalid-code'
  | 'not-found'
  | 'expired'
  | 'mcp-disabled'
  | 'server-error';
