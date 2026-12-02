/**
 * Device sessions for the sync API. The browser holds only an HttpOnly cookie;
 * the database holds only its SHA-256 hash. Sessions never authorise /mcp.
 */
import type { Request, Response, NextFunction } from 'express';
import type { DB } from '../db/database.ts';
import type { Config } from '../config.ts';
import { randomToken, sha256 } from '../util/crypto.ts';

export const SESSION_COOKIE = 'aline_session';
const SESSION_DAYS = 180;
const DAY = 86_400_000;

export interface DeviceAuth {
  deviceId: string;
  deviceName: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    device?: DeviceAuth;
  }
}

export function createSession(db: DB, deviceId: string): string {
  const token = randomToken(32);
  const t = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, device_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(sha256(token), deviceId, t, t + SESSION_DAYS * DAY, t);
  return token;
}

export function setSessionCookie(res: Response, cfg: Config, token: string) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: cfg.secureCookies,
    sameSite: 'strict',
    path: '/api',
    maxAge: SESSION_DAYS * DAY,
  });
}

export function clearSessionCookie(res: Response, cfg: Config) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: cfg.secureCookies, sameSite: 'strict', path: '/api' });
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

type Lookup = { ok: true; auth: DeviceAuth } | { ok: false; code: 'unauthenticated' | 'revoked' };

export function lookupSession(db: DB, req: Request): Lookup {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return { ok: false, code: 'unauthenticated' };
  const row = db
    .prepare('SELECT s.device_id, s.expires_at, s.last_used_at, d.name, d.revoked_at FROM sessions s JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?')
    .get(sha256(token)) as { device_id: string; expires_at: number; last_used_at: number; name: string; revoked_at: number | null } | undefined;
  if (!row) return { ok: false, code: 'unauthenticated' };
  if (row.revoked_at) return { ok: false, code: 'revoked' };
  const t = Date.now();
  if (row.expires_at < t) return { ok: false, code: 'unauthenticated' };
  // Sliding renewal, written at most once per hour.
  if (t - row.last_used_at > 3_600_000) {
    db.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?').run(t, t + SESSION_DAYS * DAY, sha256(token));
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(t, row.device_id);
  }
  return { ok: true, auth: { deviceId: row.device_id, deviceName: row.name } };
}

/** Requires a valid, unrevoked device session. */
export function requireDevice(db: DB) {
  return (req: Request, res: Response, next: NextFunction) => {
    const r = lookupSession(db, req);
    if (!r.ok) {
      res.status(401).json({ error: r.code });
      return;
    }
    req.device = r.auth;
    next();
  };
}

/** Revocation takes effect immediately; session rows stay (inert) so the device is told why it lost access. */
export function revokeDevice(db: DB, deviceId: string) {
  db.prepare('UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(Date.now(), deviceId);
}

export function createDevice(db: DB, id: string, name: string) {
  const t = Date.now();
  db.prepare('INSERT INTO devices (id, name, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
}

// eslint-disable-next-line no-control-regex -- strip control characters on purpose
export const cleanDeviceName = (s: unknown) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '') || 'Gerät';
