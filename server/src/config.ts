/**
 * Server configuration from environment variables. See server/.env.example.
 * Defaults are safe for local use: loopback only, data in ./server-data.
 */
import { resolve } from 'node:path';

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  /** The origin users and Claude reach the server at (scheme + host [+ port]). */
  publicUrl: URL;
  /** Built PWA to serve (same origin as the API). */
  staticDir: string | null;
  /** Number of reverse-proxy hops to trust for client IPs (rate limits). 0 = none. */
  trustProxy: number;
  /** Extra Host header names accepted besides the public URL host (comma-separated). */
  extraHosts: string[];
  serverName: string;
  /** Secure cookies: on when the public URL is https. */
  secureCookies: boolean;
  /** Allow an http public URL that is not loopback (only for isolated test setups). */
  allowInsecure: boolean;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
export const isLoopbackHost = (h: string) => LOOPBACK.has(h);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const host = env.ALINE_HOST?.trim() || '127.0.0.1';
  const port = Number(env.ALINE_PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('ALINE_PORT ist ungültig.');
  const publicUrl = new URL(env.ALINE_PUBLIC_URL?.trim() || `http://localhost:${port}`);
  publicUrl.pathname = '/';
  publicUrl.search = '';
  publicUrl.hash = '';
  const allowInsecure = env.ALINE_ALLOW_INSECURE_HTTP === '1';
  if (publicUrl.protocol !== 'https:' && !isLoopbackHost(publicUrl.hostname) && !allowInsecure) {
    throw new Error(
      `ALINE_PUBLIC_URL (${publicUrl.origin}) ist kein HTTPS. Für andere Geräte ist TLS Pflicht (z. B. Reverse Proxy). Nur für isolierte Tests: ALINE_ALLOW_INSECURE_HTTP=1.`,
    );
  }
  const staticDir = env.ALINE_STATIC_DIR === '' ? null : resolve(env.ALINE_STATIC_DIR ?? 'dist');
  return {
    dataDir: resolve(env.ALINE_DATA_DIR ?? 'server-data'),
    host,
    port,
    publicUrl,
    staticDir,
    trustProxy: Number(env.ALINE_TRUST_PROXY ?? 0) || 0,
    extraHosts: (env.ALINE_EXTRA_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    serverName: env.ALINE_SERVER_NAME?.trim() || 'Aline',
    secureCookies: publicUrl.protocol === 'https:',
    allowInsecure,
  };
}

export const origin = (c: Config) => c.publicUrl.origin;
export const mcpResourceUrl = (c: Config) => new URL('/mcp', c.publicUrl);
