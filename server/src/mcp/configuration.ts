/** MCP on/off switch (stored server-side, default off) and derived endpoints. */
import type { DB } from '../db/database.ts';
import { getMeta, setMeta } from '../db/database.ts';
import { mcpResourceUrl, type Config } from '../config.ts';

export const MCP_SCOPE = 'mcp:connect';
export const ACCESS_TOKEN_TTL_S = 3600;
export const REFRESH_TOKEN_TTL_S = 30 * 86_400;

export const isMcpEnabled = (db: DB) => getMeta(db, 'mcp_enabled') === '1';
export const setMcpEnabled = (db: DB, on: boolean) => setMeta(db, 'mcp_enabled', on ? '1' : '0');

export function mcpEndpoints(cfg: Config) {
  const resource = mcpResourceUrl(cfg);
  return {
    endpoint: resource.href,
    transport: 'Streamable HTTP',
    protectedResourceMetadata: new URL('/.well-known/oauth-protected-resource/mcp', cfg.publicUrl).href,
    authorizationServerMetadata: new URL('/.well-known/oauth-authorization-server', cfg.publicUrl).href,
  };
}
