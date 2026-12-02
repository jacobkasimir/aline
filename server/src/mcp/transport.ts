/**
 * Streamable HTTP transport for /mcp (official SDK), in stateless mode:
 * every POST gets a fresh server + transport bound to the caller's verified token.
 * No server-side MCP session survives a request, so restarts need no recovery and
 * a session id can never stand in for authentication (there is none).
 */
import type { Request, Response, RequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { DB } from '../db/database.ts';
import { createMcpServer } from './server.ts';
import type { ToolRegistry } from './tool-registry.ts';
import { recordEvent } from './connection-state.ts';
import { SELF_TEST_CLIENT_ID } from './auth.ts';

interface InitParams {
  protocolVersion?: string;
  clientInfo?: { name?: string; version?: string };
}

function initializeMessage(body: unknown): InitParams | null {
  const msgs = Array.isArray(body) ? body : [body];
  for (const m of msgs) if (m && typeof m === 'object' && (m as { method?: unknown }).method === 'initialize') return ((m as { params?: InitParams }).params ?? {}) as InitParams;
  return null;
}

export function mcpPostHandler(db: DB, registry: ToolRegistry): RequestHandler {
  return async (req: Request, res: Response) => {
    const auth = req.auth!;
    const ctx = { clientId: auth.clientId, scopes: auth.scopes };
    const server = createMcpServer(registry, ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    const init = initializeMessage(req.body);
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      if (init) {
        recordEvent(db, {
          kind: 'initialize',
          ok: res.statusCode < 400,
          clientId: auth.clientId,
          clientName: init.clientInfo?.name ?? null,
          clientVersion: init.clientInfo?.version ?? null,
          protocolVersion: init.protocolVersion ?? null,
          errorCode: res.statusCode < 400 ? null : `http-${res.statusCode}`,
          selfTest: auth.clientId === SELF_TEST_CLIENT_ID,
        });
      }
    } catch {
      if (init) recordEvent(db, { kind: 'initialize', ok: false, clientId: auth.clientId, clientName: null, clientVersion: null, protocolVersion: null, errorCode: 'internal', selfTest: false });
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  };
}

/** Stateless server: no standalone SSE stream and no sessions to delete. */
export const mcpMethodNotAllowed: RequestHandler = (_req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
};
