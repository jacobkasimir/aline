/**
 * MCP wiring: OAuth endpoints (SDK router), consent page, the /mcp resource, and the
 * owner-facing admin API used by Settings → Claude / MCP (device session, not an MCP token).
 */
import express, { Router, type Express } from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DB } from '../db/database.ts';
import { mcpResourceUrl, type Config } from '../config.ts';
import { requireDevice } from '../auth/sessions.ts';
import { AlineOAuthProvider } from '../mcp/auth.ts';
import { consentPage, consentStatus, CONSENT_TEXT } from '../mcp/consent.ts';
import { mcpMethodNotAllowed, mcpPostHandler } from '../mcp/transport.ts';
import { isMcpEnabled, MCP_SCOPE, mcpEndpoints, setMcpEnabled } from '../mcp/configuration.ts';
import { lastSuccessfulInitialize, recentEvents, recordEvent } from '../mcp/connection-state.ts';
import type { ToolRegistry } from '../mcp/tool-registry.ts';
import { limits } from './security.ts';

export function installMcp(app: Express, db: DB, cfg: Config, registry: ToolRegistry, getPort: () => number) {
  const provider = new AlineOAuthProvider(db, cfg);
  const resource = mcpResourceUrl(cfg);

  if (cfg.allowInsecure) process.env.MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL = '1';
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: cfg.publicUrl,
      resourceServerUrl: resource,
      resourceName: 'Aline',
      scopesSupported: [MCP_SCOPE],
    }),
  );

  app.get('/oauth/consent', limits.consent(), consentPage(provider));
  app.get('/oauth/consent/status', limits.consent(), consentStatus(provider));

  const bearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [MCP_SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    expectedResource: resource,
  });
  const allowedOrigins = new Set([cfg.publicUrl.origin, ...(process.env.ALINE_MCP_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)]);

  const mcp = Router();
  mcp.use(limits.mcp());
  // Browsers send Origin; a foreign web page must not drive the endpoint (DNS rebinding / CSRF).
  mcp.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && !allowedOrigins.has(o)) {
      res.status(403).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Origin not allowed.' }, id: null });
      return;
    }
    if (!isMcpEnabled(db)) {
      res.status(503).json({ jsonrpc: '2.0', error: { code: -32000, message: 'MCP is disabled on this server.' }, id: null });
      return;
    }
    next();
  });
  mcp.use((req, res, next) => {
    // Record failed authentication attempts that carried a token (expired/revoked) — never the token itself.
    if (req.headers.authorization)
      res.on('finish', () => {
        if (res.statusCode === 401) recordEvent(db, { kind: 'auth-failed', ok: false, clientId: null, clientName: null, clientVersion: null, protocolVersion: null, errorCode: 'invalid-token', selfTest: false });
      });
    next();
  });
  mcp.post('/', express.json({ limit: '1mb' }), bearer, mcpPostHandler(db, registry));
  mcp.get('/', bearer, mcpMethodNotAllowed);
  mcp.delete('/', bearer, mcpMethodNotAllowed);
  app.use('/mcp', mcp);

  // ---- Owner admin API (device session) ----
  const admin = Router();
  admin.use(requireDevice(db));

  admin.get('/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      enabled: isMcpEnabled(db),
      ...mcpEndpoints(cfg),
      authentication: 'OAuth 2.1 (Authorization Code + PKCE, dynamische Client-Registrierung)',
      consentText: CONSENT_TEXT,
      toolCount: registry.size,
      clients: provider.authorizedClients(),
      pendingRequests: provider.listPending(),
      lastInitialize: lastSuccessfulInitialize(db, false),
      lastSelfTest: lastSuccessfulInitialize(db, true),
      events: recentEvents(db, 15),
    });
  });

  admin.post('/enabled', (req, res) => {
    setMcpEnabled(db, req.body?.enabled === true);
    res.json({ enabled: isMcpEnabled(db) });
  });

  admin.post('/requests/:id/decision', (req, res) => {
    const ok = provider.decide(String(req.params.id), req.body?.approve === true);
    res.status(ok ? 200 : 409).json(ok ? { ok: true } : { error: 'expired' });
  });

  admin.delete('/clients/:id', (req, res) => {
    const ok = provider.revokeClient(String(req.params.id));
    res.status(ok ? 200 : 404).json(ok ? { ok: true } : { error: 'not-found' });
  });

  /**
   * Protocol self-test: the server runs a real MCP client handshake against its own /mcp over
   * loopback with a 60-second internal token. Proves the endpoint and protocol work; it does
   * NOT prove that a Claude client is connected. No credential is sent to the browser.
   */
  admin.post('/self-test', async (_req, res) => {
    if (!isMcpEnabled(db)) {
      res.status(409).json({ error: 'mcp-disabled' });
      return;
    }
    const token = provider.selfTestToken();
    const client = new Client({ name: 'aline-self-test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${getPort()}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      let unknownToolRejected = false;
      try {
        await client.callTool({ name: 'nonexistent_tool', arguments: {} });
      } catch {
        unknownToolRejected = true;
      }
      res.json({
        ok: true,
        protocolVersion: transport.protocolVersion ?? null,
        serverInfo: client.getServerVersion() ?? null,
        capabilities: client.getServerCapabilities() ?? null,
        toolCount: tools.tools.length,
        unknownToolRejected,
      });
    } catch {
      res.status(502).json({ ok: false, error: 'handshake-failed' });
    } finally {
      await client.close().catch(() => {});
      provider.revokeTokenValue(token);
    }
  });

  return { admin, provider };
}
