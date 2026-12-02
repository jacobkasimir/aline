/** Setup, pairing, session and device management (/api). */
import { Router } from 'express';
import QRCode from 'qrcode';
import type { DB } from '../db/database.ts';
import type { Config } from '../config.ts';
import { getMeta } from '../db/database.ts';
import { completeSetup, hasActiveDevices } from '../auth/setup.ts';
import { claimPairing, decidePairing, finishPairing, openPairing, viewPairing } from '../auth/pairing.ts';
import { cleanDeviceName, clearSessionCookie, requireDevice, revokeDevice, setSessionCookie } from '../auth/sessions.ts';
import { limits } from './security.ts';
import { PROTOCOL_VERSION, type HealthResponse } from '../../../shared/sync/protocol.ts';

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.length <= max ? v : '');

export function deviceRoutes(db: DB, cfg: Config): Router {
  const r = Router();
  const auth = requireDevice(db);

  // Minimal health: no personal data, no counts, no versions beyond the protocol.
  r.get('/health', (_req, res) => {
    const body: HealthResponse = {
      service: 'aline-sync',
      ok: true,
      protocol: PROTOCOL_VERSION,
      serverId: getMeta(db, 'server_id') ?? '',
      serverName: cfg.serverName,
      setupRequired: !hasActiveDevices(db),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(body);
  });

  r.post('/setup', limits.setup(), (req, res) => {
    const out = completeSetup(db, str(req.body?.code), cleanDeviceName(req.body?.deviceName));
    if (!out.ok) {
      res.status(out.code === 'setup-done' ? 409 : 400).json({ error: out.code });
      return;
    }
    setSessionCookie(res, cfg, out.token);
    res.json({ deviceId: out.deviceId });
  });

  r.post('/pair/claim', limits.pairClaim(), (req, res) => {
    const out = claimPairing(db, str(req.body?.secret), cleanDeviceName(req.body?.deviceName));
    if (!out.ok) {
      res.status(400).json({ error: out.code });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ claimToken: out.claimToken, verifyCode: out.verifyCode, expiresAt: out.expiresAt, serverName: cfg.serverName, serverId: getMeta(db, 'server_id') });
  });

  r.post('/pair/finish', limits.pairPoll(), (req, res) => {
    const out = finishPairing(db, str(req.body?.claimToken));
    res.setHeader('Cache-Control', 'no-store');
    if (out.state === 'completed') {
      setSessionCookie(res, cfg, out.token);
      res.json({ state: 'completed', deviceId: out.deviceId });
      return;
    }
    res.status(out.state === 'invalid' ? 400 : 200).json({ state: out.state });
  });

  r.get('/session', auth, (req, res) => res.json(req.device));

  /** "Verbindung trennen": this device gives up its own access. Local data on the device is untouched. */
  r.post('/session/disconnect', auth, (req, res) => {
    revokeDevice(db, req.device!.deviceId);
    clearSessionCookie(res, cfg);
    res.json({ ok: true });
  });

  r.get('/devices', auth, (req, res) => {
    const rows = db.prepare('SELECT id, name, created_at, last_seen_at, last_sync_at FROM devices WHERE revoked_at IS NULL ORDER BY created_at').all() as {
      id: string;
      name: string;
      created_at: number;
      last_seen_at: number | null;
      last_sync_at: number | null;
    }[];
    res.json({
      devices: rows.map((d) => ({ id: d.id, name: d.name, createdAt: d.created_at, lastSeenAt: d.last_seen_at, lastSyncAt: d.last_sync_at, current: d.id === req.device!.deviceId })),
    });
  });

  r.patch('/devices/:id', auth, (req, res) => {
    const name = cleanDeviceName(req.body?.name);
    const out = db.prepare('UPDATE devices SET name = ? WHERE id = ? AND revoked_at IS NULL').run(name, String(req.params.id));
    res.status(Number(out.changes) ? 200 : 404).json(Number(out.changes) ? { ok: true } : { error: 'not-found' });
  });

  /** Revokes another device: it loses server access immediately. Its local data is NOT deleted remotely. */
  r.delete('/devices/:id', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL').get(String(req.params.id));
    if (!exists) {
      res.status(404).json({ error: 'not-found' });
      return;
    }
    revokeDevice(db, String(req.params.id));
    if (String(req.params.id) === req.device!.deviceId) clearSessionCookie(res, cfg);
    res.json({ ok: true });
  });

  r.post('/devices/pairings', auth, async (req, res) => {
    const p = openPairing(db, req.device!.deviceId);
    // Secret in the fragment: never sent to the server by the new device's browser, never in logs or Referer.
    const url = `${cfg.publicUrl.origin}/settings/sync#pair=${encodeURIComponent(p.secret)}`;
    const qrSvg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ id: p.id, secret: p.secret, url, qrSvg, expiresAt: p.expiresAt });
  });

  r.get('/devices/pairings/:id', auth, (req, res) => {
    const v = viewPairing(db, String(req.params.id), req.device!.deviceId);
    res.setHeader('Cache-Control', 'no-store');
    if (!v) res.status(404).json({ error: 'not-found' });
    else res.json(v);
  });

  r.post('/devices/pairings/:id/decision', auth, (req, res) => {
    const ok = decidePairing(db, String(req.params.id), req.device!.deviceId, req.body?.approve === true);
    res.status(ok ? 200 : 409).json(ok ? { ok: true } : { error: 'expired' });
  });

  return r;
}
