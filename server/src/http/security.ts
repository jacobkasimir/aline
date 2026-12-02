import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { hostHeaderValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import type { Config } from '../config.ts';
import { CSRF_HEADER, PROTOCOL_HEADER, PROTOCOL_VERSION } from '../../../shared/sync/protocol.ts';

/** DNS-rebinding defence: only the configured public host (+ loopback names) is served. */
export function hostCheck(cfg: Config): RequestHandler {
  return hostHeaderValidation([cfg.publicUrl.hostname, ...cfg.extraHosts, 'localhost', '127.0.0.1', '[::1]']);
}

export function securityHeaders(cfg: Config): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (cfg.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}

/**
 * CSRF defence for state-changing /api calls: custom header (cannot be sent cross-site
 * without a CORS preflight, which this server never grants) and, if present, a matching Origin.
 * Session cookies are additionally SameSite=Strict.
 */
export function csrfCheck(cfg: Config): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (req.headers[CSRF_HEADER] !== '1' || (origin && origin !== cfg.publicUrl.origin && !isLoopbackOrigin(origin, cfg))) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    next();
  };
}

/** During local development the app may run on the Vite dev port and proxy to the server. */
function isLoopbackOrigin(origin: string, cfg: Config): boolean {
  if (cfg.secureCookies) return false;
  try {
    const u = new URL(origin);
    return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Rejects clients speaking another sync protocol version with a clear code. */
export const requireProtocol: RequestHandler = (req, res, next) => {
  const v = Number(req.headers[PROTOCOL_HEADER]);
  if (v !== PROTOCOL_VERSION) {
    res.status(426).json({ error: 'protocol-mismatch', serverProtocol: PROTOCOL_VERSION });
    return;
  }
  next();
};

const limiter = (windowMs: number, limit: number) =>
  rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, handler: (_req, res) => void res.status(429).json({ error: 'rate-limited' }) });

export const limits = {
  setup: () => limiter(15 * 60_000, 10),
  pairClaim: () => limiter(10 * 60_000, 10),
  pairPoll: () => limiter(10 * 60_000, 400),
  api: () => limiter(60_000, 600),
  mcp: () => limiter(60_000, 120),
  consent: () => limiter(10 * 60_000, 400),
};

/** Final error handler: never leaks stack traces, tokens or request data. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
  if (status >= 500) console.error('[aline] Serverfehler:', err instanceof Error ? err.message : 'unbekannt');
  if (res.headersSent) return;
  const code = status === 413 ? 'invalid-request' : status === 400 ? 'invalid-request' : 'server-error';
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: code });
}
