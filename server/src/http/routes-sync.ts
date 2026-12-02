/** Sync protocol endpoints (/api/sync). Device session + protocol header required. */
import { Router } from 'express';
import type { DB } from '../db/database.ts';
import { requireDevice } from '../auth/sessions.ts';
import { requireProtocol } from './security.ts';
import { CursorExpiredError, listConflicts, pull, push, resolveConflict, syncStats } from '../sync/store.ts';
import { MAX_PULL_LIMIT, MAX_PUSH_OPS, type ConflictResolution, type SyncOp, type SyncStatusResponse } from '../../../shared/sync/protocol.ts';

export function syncRoutes(db: DB): Router {
  const r = Router();
  r.use(requireDevice(db), requireProtocol);
  r.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  r.get('/status', (req, res) => {
    const body: SyncStatusResponse = { deviceId: req.device!.deviceId, deviceName: req.device!.deviceName, ...syncStats(db) };
    res.json(body);
  });

  r.post('/push', (req, res) => {
    const ops = req.body?.ops;
    if (!Array.isArray(ops) || ops.length > MAX_PUSH_OPS) {
      res.status(400).json({ error: 'invalid-request' });
      return;
    }
    res.json({ results: push(db, req.device!.deviceId, ops as SyncOp[]) });
  });

  r.get('/pull', (req, res) => {
    const since = Number(req.query.since ?? 0);
    const limit = Number(req.query.limit ?? MAX_PULL_LIMIT);
    if (!Number.isInteger(since) || since < 0 || !Number.isInteger(limit)) {
      res.status(400).json({ error: 'invalid-request' });
      return;
    }
    try {
      res.json(pull(db, since, limit));
    } catch (e) {
      if (e instanceof CursorExpiredError) res.status(410).json({ error: 'cursor-expired' });
      else throw e;
    }
  });

  r.get('/conflicts', (_req, res) => res.json({ conflicts: listConflicts(db) }));

  r.post('/conflicts/:id/resolve', (req, res) => {
    const choice = req.body?.choice;
    if (!['server', 'device', 'restore', 'discard'].includes(choice)) {
      res.status(400).json({ error: 'invalid-request' });
      return;
    }
    const out = resolveConflict(db, req.device!.deviceId, String(req.params.id), { choice } as ConflictResolution);
    res.status(out === 'ok' ? 200 : out === 'not-found' ? 404 : 400).json(out === 'ok' ? { ok: true } : { error: out });
  });

  return r;
}
