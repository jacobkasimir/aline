// MCP connector entry point: OAuth-protected Streamable HTTP endpoint for Claude.
// withOAuthProtectedResource serves `<function url>/oauth-protected-resource` (RFC 9728) and adds the
// WWW-Authenticate challenge to 401s; withSupabase verifies the user's token (JWKS) and hands us a client
// scoped to that token, so RLS applies. No service-role key is used here.
// Stateless: one server and transport per request. Request contents are never logged.
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { pipeline } from '@supabase/middleware';
import { withOAuthProtectedResource, withSupabase } from '@supabase/server';
import { corsHeaders, json } from '../_shared/http.ts';
import { buildServer } from './lib/server.ts';
import { supabaseStore } from './lib/store.ts';

/** CORS as in _shared/http.ts, widened for the MCP transport headers. */
function mcpCors(req: Request): Record<string, string> {
  return {
    ...corsHeaders(req),
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  };
}

const handler = pipeline(
  [withOAuthProtectedResource(), withSupabase({ auth: 'user', cors: 'disabled' })],
  async (req: Request, ctx) => {
    // Only tokens issued to an OAuth client (Claude) may use the connector, not the app's own sessions.
    const clientId = (ctx.jwtClaims as { client_id?: unknown } | null)?.client_id;
    if (typeof clientId !== 'string' || !clientId) return json(req, { error: 'oauth-client-required' }, 403);
    // Stateless mode has no server-initiated stream.
    if (req.method !== 'POST') return json(req, { error: 'method-not-allowed' }, 405);

    const server = buildServer(supabaseStore(ctx.supabase, clientId));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return await transport.handleRequest(req);
  },
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS' && !new URL(req.url).pathname.endsWith('/oauth-protected-resource')) {
    return new Response(null, { status: 204, headers: mcpCors(req) });
  }
  let res: Response;
  try {
    res = await handler(req);
  } catch (e) {
    console.error('mcp request failed', e instanceof Error ? e.name : typeof e);
    res = json(req, { error: 'internal-error' }, 500);
  }
  // Re-wrap: responses from fetch-style handlers may have immutable headers.
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(mcpCors(req))) if (!headers.has(k)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
});
