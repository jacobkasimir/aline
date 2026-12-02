import express, { type Express } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from '../db/database.ts';
import type { Config } from '../config.ts';
import { csrfCheck, errorHandler, hostCheck, limits, securityHeaders } from './security.ts';
import { deviceRoutes } from './routes-devices.ts';
import { syncRoutes } from './routes-sync.ts';
import { installMcp } from './routes-mcp.ts';
import { createToolRegistry } from '../mcp/tools/index.ts';
import { MAX_BODY_BYTES } from '../../../shared/sync/protocol.ts';

export function createApp(db: DB, cfg: Config, getPort: () => number): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy || false);
  app.use(hostCheck(cfg));
  app.use(securityHeaders(cfg));

  // OAuth + MCP (own body parsers, own auth). Mounted before /api so the API parser never sees MCP traffic.
  const { admin } = installMcp(app, db, cfg, createToolRegistry(), getPort);

  // ---- /api: same-origin JSON API for the PWA ----
  const api = express.Router();
  api.use(limits.api());
  api.use(express.json({ limit: MAX_BODY_BYTES }));
  api.use(csrfCheck(cfg));
  api.use((req, res, next) => {
    // Device APIs never accept bearer tokens (MCP tokens must not open sync).
    if (req.headers.authorization) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    next();
  });
  api.use(deviceRoutes(db, cfg));
  api.use('/sync', syncRoutes(db));
  api.use('/mcp', admin);
  api.use((_req, res) => void res.status(404).json({ error: 'not-found' }));
  app.use('/api', api);

  // ---- The PWA itself (same origin) ----
  if (cfg.staticDir && existsSync(join(cfg.staticDir, 'index.html'))) {
    const dir = cfg.staticDir;
    app.use(
      express.static(dir, {
        index: false,
        setHeaders(res, path) {
          if (/[\\/](sw\.js|sw-notifications\.js|manifest\.webmanifest|index\.html)$/.test(path)) res.setHeader('Cache-Control', 'no-cache');
          else if (/[\\/]assets[\\/]/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.get(/^(?!\/(api|mcp|oauth|\.well-known)(\/|$)).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(dir, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
