import { db } from '../db/db';
import type { SyncConfigRow, SyncStatusCode } from './outbox';

export const DEFAULT_CONFIG: SyncConfigRow = {
  key: 'config',
  enabled: false,
  initialDone: false,
  deviceId: null,
  deviceName: '',
  serverId: null,
  serverName: null,
  origin: typeof location !== 'undefined' ? location.origin : '',
  cursor: 0,
  lastSuccessAt: null,
  lastAttemptAt: null,
  status: 'local-only',
  lastError: null,
  pairedAt: null,
};

export async function getConfig(): Promise<SyncConfigRow> {
  return { ...DEFAULT_CONFIG, ...((await db.syncState.get('config')) ?? {}) };
}

export async function patchConfig(patch: Partial<SyncConfigRow>): Promise<SyncConfigRow> {
  return db.transaction('rw', db.syncState, async () => {
    const next = { ...(await getConfig()), ...patch, key: 'config' as const };
    await db.syncState.put(next);
    return next;
  });
}

export const setStatus = (status: SyncStatusCode, lastError: string | null = null) => patchConfig({ status, lastError });

/** Default device name from the user agent (editable). */
export function suggestDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android-Gerät';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows-PC';
  return 'Gerät';
}
