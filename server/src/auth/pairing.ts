/**
 * Pairing a new device:
 *  1. An authorised device opens a pairing (10 min, single use) and shows a QR code / typable secret.
 *     The secret travels in the URL fragment, which never reaches server logs or Referer headers.
 *  2. The new device claims it with the secret and its name. It receives a claim token
 *     (kept in memory) and both screens show the same 6-digit check number.
 *  3. The existing device approves after comparing the number.
 *  4. The new device exchanges the claim token for its own session cookie. Done once.
 * No long-lived credential is ever part of the QR code.
 */
import type { DB } from '../db/database.ts';
import { tx } from '../db/database.ts';
import { humanSecret, newId, normaliseSecret, randomToken, sha256, verifyCode } from '../util/crypto.ts';
import { createDevice, createSession } from './sessions.ts';

export const PAIRING_TTL_MS = 10 * 60_000;

interface PairingRow {
  id: string;
  created_by: string;
  expires_at: number;
  status: 'open' | 'claimed' | 'approved' | 'completed' | 'rejected';
  claim_hash: string | null;
  device_name: string | null;
  verify_code: string | null;
  device_id: string | null;
  attempts: number;
}

export function openPairing(db: DB, createdBy: string): { id: string; secret: string; expiresAt: number } {
  const secret = humanSecret(8);
  const id = newId();
  const t = Date.now();
  db.prepare("INSERT INTO pairings (id, secret_hash, created_by, created_at, expires_at, status) VALUES (?, ?, ?, ?, ?, 'open')").run(id, sha256(normaliseSecret(secret)), createdBy, t, t + PAIRING_TTL_MS);
  return { id, secret, expiresAt: t + PAIRING_TTL_MS };
}

export type ClaimResult = { ok: true; claimToken: string; verifyCode: string; expiresAt: number } | { ok: false; code: 'invalid-code' | 'expired' };

export function claimPairing(db: DB, rawSecret: string, deviceName: string): ClaimResult {
  return tx(db, () => {
    const row = db.prepare('SELECT * FROM pairings WHERE secret_hash = ?').get(sha256(normaliseSecret(rawSecret))) as PairingRow | undefined;
    if (!row || row.status !== 'open') return { ok: false, code: 'invalid-code' } as const;
    if (row.expires_at < Date.now()) return { ok: false, code: 'expired' } as const;
    const claimToken = randomToken(32);
    const code = verifyCode();
    db.prepare("UPDATE pairings SET status = 'claimed', claim_hash = ?, device_name = ?, verify_code = ? WHERE id = ?").run(sha256(claimToken), deviceName, code, row.id);
    return { ok: true, claimToken, verifyCode: code, expiresAt: row.expires_at } as const;
  });
}

export interface PairingView {
  id: string;
  status: PairingRow['status'] | 'expired';
  deviceName: string | null;
  verifyCode: string | null;
  expiresAt: number;
}

export function viewPairing(db: DB, id: string, viewer: string): PairingView | null {
  const row = db.prepare('SELECT * FROM pairings WHERE id = ? AND created_by = ?').get(id, viewer) as PairingRow | undefined;
  if (!row) return null;
  const expired = row.expires_at < Date.now() && row.status !== 'completed';
  return { id: row.id, status: expired ? 'expired' : row.status, deviceName: row.device_name, verifyCode: row.verify_code, expiresAt: row.expires_at };
}

/** Existing device decides. Approval is only possible for a claimed, unexpired pairing it created. */
export function decidePairing(db: DB, id: string, viewer: string, approve: boolean): boolean {
  const r = db
    .prepare(`UPDATE pairings SET status = ? WHERE id = ? AND created_by = ? AND status = 'claimed' AND expires_at >= ?`)
    .run(approve ? 'approved' : 'rejected', id, viewer, Date.now());
  return Number(r.changes) === 1;
}

export type FinishResult =
  | { state: 'waiting' }
  | { state: 'rejected' }
  | { state: 'expired' }
  | { state: 'completed'; deviceId: string; token: string }
  | { state: 'invalid' };

/** New device polls with its claim token. Completes exactly once. */
export function finishPairing(db: DB, claimToken: string): FinishResult {
  return tx(db, () => {
    const row = db.prepare('SELECT * FROM pairings WHERE claim_hash = ?').get(sha256(claimToken)) as PairingRow | undefined;
    if (!row) return { state: 'invalid' } as const;
    if (row.status === 'rejected') return { state: 'rejected' } as const;
    if (row.expires_at < Date.now() && row.status !== 'approved') return { state: 'expired' } as const;
    if (row.status === 'claimed') return { state: 'waiting' } as const;
    if (row.status !== 'approved') return { state: 'invalid' } as const;
    const deviceId = newId();
    createDevice(db, deviceId, row.device_name ?? 'Gerät');
    db.prepare("UPDATE pairings SET status = 'completed', device_id = ?, claim_hash = NULL WHERE id = ?").run(deviceId, row.id);
    return { state: 'completed', deviceId, token: createSession(db, deviceId) } as const;
  });
}
