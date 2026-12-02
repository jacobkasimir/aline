/**
 * Owner bootstrap. The first device is authorised with a one-time setup code that only
 * someone with access to the server process (console / data directory) can obtain.
 * Opening the public URL first grants nothing.
 */
import type { DB } from '../db/database.ts';
import { tx } from '../db/database.ts';
import { humanSecret, newId, normaliseSecret, sha256 } from '../util/crypto.ts';
import { createDevice, createSession } from './sessions.ts';

const CODE_TTL_MS = 24 * 3_600_000;

export const hasActiveDevices = (db: DB) => !!db.prepare('SELECT 1 FROM devices WHERE revoked_at IS NULL LIMIT 1').get();

/** Creates a new setup code (invalidating older unused ones) and returns it in clear text exactly once. */
export function issueSetupCode(db: DB): { code: string; expiresAt: number } {
  const code = humanSecret(6);
  const t = Date.now();
  tx(db, () => {
    db.prepare('UPDATE setup_codes SET used_at = ? WHERE used_at IS NULL').run(t);
    db.prepare('INSERT INTO setup_codes (code_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(normaliseSecret(code)), t, t + CODE_TTL_MS);
  });
  return { code, expiresAt: t + CODE_TTL_MS };
}

export type SetupResult = { ok: true; deviceId: string; token: string } | { ok: false; code: 'setup-done' | 'invalid-code' };

/** Atomic: verifies and consumes the code, then creates the first device and its session. */
export function completeSetup(db: DB, rawCode: string, deviceName: string): SetupResult {
  return tx(db, () => {
    if (hasActiveDevices(db)) return { ok: false, code: 'setup-done' } as const;
    const row = db.prepare('SELECT code_hash, expires_at, used_at FROM setup_codes WHERE code_hash = ?').get(sha256(normaliseSecret(rawCode))) as
      | { code_hash: string; expires_at: number; used_at: number | null }
      | undefined;
    if (!row || row.used_at || row.expires_at < Date.now()) return { ok: false, code: 'invalid-code' } as const;
    db.prepare('UPDATE setup_codes SET used_at = ? WHERE code_hash = ?').run(Date.now(), row.code_hash);
    const deviceId = newId();
    createDevice(db, deviceId, deviceName);
    return { ok: true, deviceId, token: createSession(db, deviceId) } as const;
  });
}

/** Recovery when every device is lost: revokes all devices (data stays) and issues a new setup code. */
export function resetAccess(db: DB): { code: string; expiresAt: number } {
  const t = Date.now();
  tx(db, () => {
    db.prepare('UPDATE devices SET revoked_at = COALESCE(revoked_at, ?)').run(t);
    db.prepare('DELETE FROM sessions').run();
    db.prepare("UPDATE pairings SET status = 'rejected' WHERE status IN ('open', 'claimed', 'approved')").run();
  });
  return issueSetupCode(db);
}
