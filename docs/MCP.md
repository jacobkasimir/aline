# MCP connection for Claude

**Current state: connection yes, access to your data no.** The Aline server speaks real MCP (official SDK `@modelcontextprotocol/sdk` 1.32). **No tools, no resources and no prompts** are registered. Claude can connect and sign in, but cannot read or change any tasks, notes, habits or finances.

## Overview

| Item | Implementation |
| --- | --- |
| Endpoint | `<ALINE_PUBLIC_URL>/mcp` |
| Transport | Streamable HTTP (stateless: every request authenticates itself; no session IDs that would have to survive restarts). No deprecated HTTP+SSE transport. |
| Local | `npm run server -- mcp-stdio` — the same server definition over stdio; protocol on stdout, logs on stderr. |
| Capabilities | `tools` (`listChanged: false`). `tools/list` returns `[]`, every `tools/call` is rejected with "Unknown tool". `resources`/`prompts` are not advertised. |
| Sign-in | OAuth 2.1 authorization code + PKCE (S256), Dynamic Client Registration, metadata per RFC 8414 / RFC 9728, token revocation. Protocol parts come from the SDK; storage and consent are in `server/src/mcp/auth.ts`. |
| Tokens | Access token 1 h, audience/resource = `<origin>/mcp` (verified); refresh token 30 days, rotating, reuse revokes the client. |
| Separation | MCP tokens do not open `/api/sync`; device cookies (path `/api`) do not open `/mcp`. |
| Default | MCP is **disabled** until it is switched on in the app. |

## Consent

When connecting, Claude opens a sign-in page of the server (shown to users in German) with this text:

> Claude darf sich mit diesem MCP-Server verbinden. Derzeit sind keine Tools und keine Zugriffe auf persönliche App-Daten freigegeben. Werden später Tools ergänzt, wird über deren Berechtigungen gesondert entschieden.

English translation: "Claude may connect to this MCP server. Currently, no tools and no access to personal app data are enabled. If tools are added later, their permissions will be decided separately."

The page itself approves nothing. Approval happens in Aline on a **paired device** under **Einstellungen → Integrationen (Claude / MCP) → Offene Verbindungsanfragen** (Settings → Integrations (Claude / MCP) → Open connection requests), after comparing a six-digit verification number. Only then does the server issue a one-time authorization code (5 min). The client name shown comes from the client itself and is **not verified**.

Today's consent covers only the scope `mcp:connect`. Later tools must get their own scopes; an existing approval does not automatically apply to them.

## Reachability — what actually works

- A **local** client on the Mac (stdio or `http://localhost:8787/mcp`) can reach a locally running server.
- A **remotely running connector** (e.g. Claude in the browser, whose MCP connections originate from Anthropic's servers) can **not** reach `localhost` on your Mac, nor an address that exists only on your home network.
- A private network (e.g. Tailscale) only helps clients that are themselves on that network.
- A remote connector needs an **HTTPS address that is publicly reachable** for it. This must be set up deliberately (reverse proxy, domain, firewall — see [SERVER.md](SERVER.md)). Aline does not open ports and does not start tunnels.

## Connecting clients

> **Test status:** The protocol connection was tested with the official MCP SDK client (HTTP including the full OAuth flow, as well as stdio) and with the built-in self-test. **No Claude client was tested in this environment.** The steps below match the clients' documented behavior but are **not verified** and must be confirmed manually.

### Claude Code (not verified)

```bash
claude mcp add --transport http aline https://aline.example.org/mcp
```

On first access (e.g. `/mcp` in Claude Code), the sign-in page opens in the browser; note the verification number there and approve it in Aline. Locally (server on the same Mac), `http://localhost:8787/mcp` also works.

### Claude Desktop (not verified)

- Remote: Settings → Connectors → add a custom connector with the HTTPS address `…/mcp` (requires public reachability, see above).
- Local via stdio, entry in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "aline": {
      "command": "node",
      "args": ["/Pfad/zu/aline/server/src/main.ts", "mcp-stdio"],
      "env": { "ALINE_DATA_DIR": "/Pfad/zu/aline/server-data" }
    }
  }
}
```

(`/Pfad/zu/` is German for "/path/to/" — replace it with your own path.)

stdio needs no OAuth approval: anyone who can start the process locally already has access to the data directory. There are no tools here either.

### Claude in the browser / remote connector (not verified)

Add a custom connector with the public HTTPS address `…/mcp`. The connector registers itself via Dynamic Client Registration (its HTTPS redirect URI is accepted) and opens the sign-in page.

If a client does not show a server without tools as a usable connector, that is to be expected; the protocol connection can then be demonstrated via the diagnostics in Aline („Letzte MCP-Initialisierung durch einen Client“ — "Last MCP initialization by a client").

## Status in the app

**Einstellungen → Integrationen** (Settings → Integrations) distinguishes: configured/enabled · server reachable · protocol self-test (a real MCP handshake of the server with itself over loopback, 60-second token, none of it goes to the browser) · last initialization by a **real** client (with timestamp and unverified client name). A self-test or health check is never shown as "Claude connected"; over HTTP there is no persistent live status.

Actions: copy endpoint, check reachability, test protocol, approve/reject requests, revoke clients, disable MCP. The diagnostics show only time, event, client information, protocol version and a sanitized error code — never content or tokens.

## Revoking

- Single client: **Autorisierte Clients → Widerrufen** (Authorized clients → Revoke). All its tokens become invalid immediately.
- Everything: disable MCP. While it is off, `/mcp` rejects every request and no token check succeeds.

## Adding tools (later)

Extension points: `server/src/mcp/tools/index.ts` and `server/src/mcp/tool-registry.ts`.

```
server/src/mcp/
  server.ts            MCP server definition (capabilities, handlers) – for HTTP and stdio
  transport.ts         Streamable HTTP (stateless)
  auth.ts              OAuth provider (storage, consent, tokens)
  consent.ts           Sign-in page
  connection-state.ts  technical connection log
  tool-registry.ts     central registry (validation, scope check)
  tools/index.ts       registration – empty today
  configuration.ts     on/off, endpoints, token lifetimes
```

Procedure for a tool:

1. Create a file in `server/src/mcp/tools/` with a `ToolDefinition` (name, description, JSON schema, `requiredScopes`, `handler`).
2. Validate inputs in the handler (e.g. with `zod`, already present as an SDK dependency).
3. Define a dedicated scope (e.g. `aline:tasks.read`), add it to `scopesSupported` and extend the consent page with the specific approval. Existing tokens do not automatically receive new scopes.
4. Use domain services (read via the sync store's entities or a dedicated service), no free-form SQL queries.
5. Register it in `tools/index.ts`; `listChanged` stays `false` as long as tools do not change at runtime.
6. Add tests; the existing "no tools" test must be adjusted deliberately.

Note on encryption: because the server holds content in plain text, future tools can read it — with exactly the approvals that are introduced for them. Later end-to-end encryption would prevent this unless there is an explicitly authorized decryption path.
