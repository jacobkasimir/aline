/**
 * OAuth 2.1 authorization server for MCP clients.
 *
 * Protocol handling (metadata, dynamic client registration, PKCE S256 verification,
 * redirect-URI matching, token endpoint, revocation) comes from the official MCP SDK
 * (`mcpAuthRouter`). This provider supplies storage and the owner's consent:
 *
 *  - authorize(): stores the request and shows a consent page with a 6-digit check number.
 *  - The owner approves the request inside Aline on a paired device (or denies it).
 *  - Only then is a single-use authorization code (5 min) issued.
 *  - Access tokens: 1 h, audience = <origin>/mcp. Refresh tokens: 30 d, rotated, reuse revokes the client.
 *
 * All secrets are stored as SHA-256 hashes. Device sessions are never accepted here, and
 * MCP tokens are never accepted by /api.
 */
import type { Response } from 'express';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { DB } from '../db/database.ts';
import { tx } from '../db/database.ts';
import { mcpResourceUrl, type Config } from '../config.ts';
import { randomToken, sha256, verifyCode } from '../util/crypto.ts';
import { ACCESS_TOKEN_TTL_S, MCP_SCOPE, REFRESH_TOKEN_TTL_S, isMcpEnabled } from './configuration.ts';

const REQUEST_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;
export const SELF_TEST_CLIENT_ID = 'aline-self-test';

const sameResource = (a: string, b: string) => a.replace(/#.*$/, '').replace(/\/$/, '') === b.replace(/#.*$/, '').replace(/\/$/, '');

function isAllowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  // Native/CLI clients: loopback redirects (RFC 8252). Plain http elsewhere is refused.
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

interface StoredParams {
  state?: string;
  scopes: string[];
  codeChallenge: string;
  redirectUri: string;
  resource: string;
}

export interface PendingRequest {
  id: string;
  clientId: string;
  clientName: string;
  redirectHost: string;
  verifyCode: string;
  createdAt: number;
  expiresAt: number;
}

export class AlineOAuthProvider implements OAuthServerProvider {
  readonly db: DB;
  readonly cfg: Config;

  constructor(db: DB, cfg: Config) {
    this.db = db;
    this.cfg = cfg;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    const db = this.db;
    return {
      getClient(clientId: string) {
        const r = db.prepare('SELECT info FROM oauth_clients WHERE client_id = ? AND revoked_at IS NULL').get(clientId) as { info: string } | undefined;
        return r ? (JSON.parse(r.info) as OAuthClientInformationFull) : undefined;
      },
      registerClient(client) {
        if (!isMcpEnabled(db)) throw new InvalidClientMetadataError('MCP ist auf diesem Server deaktiviert.');
        if (!client.redirect_uris.length || !client.redirect_uris.every((u) => isAllowedRedirect(String(u)))) {
          throw new InvalidClientMetadataError('redirect_uris müssen HTTPS oder Loopback-HTTP sein.');
        }
        const full = client as OAuthClientInformationFull;
        db.prepare('INSERT INTO oauth_clients (client_id, info, created_at) VALUES (?, ?, ?)').run(full.client_id, JSON.stringify(full), Date.now());
        return full;
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const resource = mcpResourceUrl(this.cfg).href;
    const back = new URL(params.redirectUri);
    if (params.state) back.searchParams.set('state', params.state);
    if (!isMcpEnabled(this.db)) {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', 'MCP ist deaktiviert.');
      res.redirect(302, back.href);
      return;
    }
    if (params.resource && !sameResource(params.resource.href, resource)) {
      back.searchParams.set('error', 'invalid_target');
      res.redirect(302, back.href);
      return;
    }
    const id = randomToken(32);
    const stored: StoredParams = { state: params.state, scopes: [MCP_SCOPE], codeChallenge: params.codeChallenge, redirectUri: params.redirectUri, resource };
    const t = Date.now();
    this.db
      .prepare("INSERT INTO oauth_requests (id, client_id, params, verify_code, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
      .run(id, client.client_id, JSON.stringify(stored), verifyCode(), t, t + REQUEST_TTL_MS);
    // The request id stays in the URL of our own consent page only (no Referer leaks: the page sets no-referrer).
    res.redirect(302, `/oauth/consent?request=${encodeURIComponent(id)}`);
  }

  /** Data for the consent page. Client name is self-declared and shown as such. */
  pendingRequest(id: string): (PendingRequest & { status: string }) | null {
    const r = this.db
      .prepare('SELECT r.*, c.info FROM oauth_requests r JOIN oauth_clients c ON c.client_id = r.client_id WHERE r.id = ?')
      .get(id) as { id: string; client_id: string; params: string; verify_code: string; status: string; created_at: number; expires_at: number; info: string } | undefined;
    if (!r) return null;
    const info = JSON.parse(r.info) as OAuthClientInformationFull;
    const p = JSON.parse(r.params) as StoredParams;
    return {
      id: r.id,
      clientId: r.client_id,
      clientName: (info.client_name ?? 'Unbenannter Client').slice(0, 80),
      redirectHost: new URL(p.redirectUri).host,
      verifyCode: r.verify_code,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      status: r.expires_at < Date.now() && r.status === 'pending' ? 'expired' : r.status,
    };
  }

  listPending(): PendingRequest[] {
    const rows = this.db.prepare("SELECT id FROM oauth_requests WHERE status = 'pending' AND expires_at > ? ORDER BY created_at").all(Date.now()) as { id: string }[];
    return rows.map((r) => this.pendingRequest(r.id)).filter((x): x is PendingRequest & { status: string } => !!x);
  }

  /** Owner decision from a paired device. */
  decide(id: string, approve: boolean): boolean {
    return tx(this.db, () => {
      const r = this.db.prepare(`UPDATE oauth_requests SET status = ? WHERE id = ? AND status = 'pending' AND expires_at > ?`).run(approve ? 'approved' : 'denied', id, Date.now());
      if (Number(r.changes) !== 1) return false;
      if (approve) this.db.prepare('UPDATE oauth_clients SET approved_at = ? WHERE client_id = (SELECT client_id FROM oauth_requests WHERE id = ?)').run(Date.now(), id);
      return true;
    });
  }

  /**
   * Called by the consent page. Once approved, issues the single-use authorization code
   * and returns the redirect target. Denied/expired requests redirect with an error.
   */
  completeRequest(id: string): { state: 'pending' } | { state: 'redirect'; url: string } | { state: 'invalid' } {
    return tx(this.db, () => {
      const r = this.db.prepare('SELECT * FROM oauth_requests WHERE id = ?').get(id) as
        | { client_id: string; params: string; status: string; expires_at: number }
        | undefined;
      if (!r) return { state: 'invalid' } as const;
      const p = JSON.parse(r.params) as StoredParams;
      const back = new URL(p.redirectUri);
      if (p.state) back.searchParams.set('state', p.state);
      back.searchParams.set('iss', this.cfg.publicUrl.origin + '/');
      if (r.status === 'pending' && r.expires_at > Date.now()) return { state: 'pending' } as const;
      if (r.status !== 'approved') {
        if (r.status === 'used') return { state: 'invalid' } as const;
        this.db.prepare("UPDATE oauth_requests SET status = 'used' WHERE id = ?").run(id);
        back.searchParams.set('error', 'access_denied');
        return { state: 'redirect', url: back.href } as const;
      }
      const code = randomToken(32);
      this.db.prepare('INSERT INTO oauth_codes (code_hash, client_id, params, expires_at) VALUES (?, ?, ?, ?)').run(sha256(code), r.client_id, r.params, Date.now() + CODE_TTL_MS);
      this.db.prepare("UPDATE oauth_requests SET status = 'used' WHERE id = ?").run(id);
      back.searchParams.set('code', code);
      return { state: 'redirect', url: back.href } as const;
    });
  }

  private codeRow(client: OAuthClientInformationFull, code: string) {
    const r = this.db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(sha256(code)) as
      | { code_hash: string; client_id: string; params: string; expires_at: number; used_at: number | null }
      | undefined;
    if (!r || r.client_id !== client.client_id || r.used_at || r.expires_at < Date.now()) throw new InvalidGrantError('Ungültiger oder abgelaufener Code.');
    return { ...r, p: JSON.parse(r.params) as StoredParams };
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    return this.codeRow(client, code).p.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    return tx(this.db, () => {
      const r = this.codeRow(client, code); // PKCE was verified by the SDK against challengeForAuthorizationCode
      if (redirectUri && redirectUri !== r.p.redirectUri) throw new InvalidGrantError('redirect_uri stimmt nicht überein.');
      if (resource && !sameResource(resource.href, r.p.resource)) throw new InvalidTargetError('Falsche Ressource.');
      this.db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?').run(Date.now(), r.code_hash);
      return this.issueTokens(client.client_id, r.p.scopes, r.p.resource);
    });
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, _scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const out = tx(this.db, () => {
      const h = sha256(refreshToken);
      const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(h) as
        | { client_id: string; scopes: string; resource: string; expires_at: number; revoked_at: number | null }
        | undefined;
      if (!r || r.client_id !== client.client_id) return { error: 'Ungültiges Refresh-Token.' } as const;
      if (r.revoked_at) {
        // Reuse of a rotated token: treat as theft and revoke everything of this client.
        // Committed before the error is raised (a throw inside the transaction would roll it back).
        this.db.prepare('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE client_id = ?').run(Date.now(), r.client_id);
        return { error: 'Refresh-Token wurde bereits verwendet.' } as const;
      }
      if (r.expires_at < Date.now()) return { error: 'Refresh-Token abgelaufen.' } as const;
      if (resource && !sameResource(resource.href, r.resource)) return { target: true } as const;
      this.db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ?').run(Date.now(), h);
      return { tokens: this.issueTokens(client.client_id, JSON.parse(r.scopes) as string[], r.resource) } as const;
    });
    if ('tokens' in out && out.tokens) return out.tokens;
    if ('target' in out) throw new InvalidTargetError('Falsche Ressource.');
    throw new InvalidGrantError(out.error);
  }

  issueTokens(clientId: string, scopes: string[], resource: string, opts: { refresh?: boolean; accessTtlS?: number } = {}): OAuthTokens {
    const t = Date.now();
    const access = randomToken(32);
    const ttl = opts.accessTtlS ?? ACCESS_TOKEN_TTL_S;
    const ins = this.db.prepare('INSERT INTO oauth_tokens (token_hash, kind, client_id, scopes, resource, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    ins.run(sha256(access), 'access', clientId, JSON.stringify(scopes), resource, t, t + ttl * 1000);
    const tokens: OAuthTokens = { access_token: access, token_type: 'bearer', expires_in: ttl, scope: scopes.join(' ') };
    if (opts.refresh !== false) {
      const refresh = randomToken(32);
      ins.run(sha256(refresh), 'refresh', clientId, JSON.stringify(scopes), resource, t, t + REFRESH_TOKEN_TTL_S * 1000);
      tokens.refresh_token = refresh;
    }
    return tokens;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    if (!isMcpEnabled(this.db)) throw new InvalidTokenError('MCP ist deaktiviert.');
    const r = this.db
      .prepare(
        `SELECT t.client_id, t.scopes, t.resource, t.expires_at FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id
         WHERE t.token_hash = ? AND t.kind = 'access' AND t.revoked_at IS NULL AND c.revoked_at IS NULL`,
      )
      .get(sha256(token)) as { client_id: string; scopes: string; resource: string; expires_at: number } | undefined;
    if (!r || r.expires_at < Date.now()) throw new InvalidTokenError('Ungültiges oder abgelaufenes Token.');
    return { token, clientId: r.client_id, scopes: JSON.parse(r.scopes) as string[], expiresAt: Math.floor(r.expires_at / 1000), resource: new URL(r.resource) };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.db.prepare('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ? AND client_id = ?').run(Date.now(), sha256(request.token), client.client_id);
  }

  /** Owner revokes a client: all its tokens stop working immediately. */
  revokeClient(clientId: string): boolean {
    return tx(this.db, () => {
      const r = this.db.prepare('UPDATE oauth_clients SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL').run(Date.now(), clientId);
      this.db.prepare('UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE client_id = ?').run(Date.now(), clientId);
      return Number(r.changes) === 1;
    });
  }

  /** Clients the owner approved at least once and that are not revoked. */
  authorizedClients(): { clientId: string; clientName: string; approvedAt: number; lastTokenAt: number | null; activeTokens: number }[] {
    const rows = this.db
      .prepare(
        `SELECT c.client_id, c.info, c.approved_at,
           (SELECT MAX(created_at) FROM oauth_tokens t WHERE t.client_id = c.client_id) AS last_token,
           (SELECT COUNT(*) FROM oauth_tokens t WHERE t.client_id = c.client_id AND t.revoked_at IS NULL AND t.expires_at > ?) AS active
         FROM oauth_clients c WHERE c.revoked_at IS NULL AND c.approved_at IS NOT NULL AND c.client_id != ? ORDER BY c.approved_at DESC`,
      )
      .all(Date.now(), SELF_TEST_CLIENT_ID) as { client_id: string; info: string; approved_at: number; last_token: number | null; active: number }[];
    return rows.map((r) => ({
      clientId: r.client_id,
      clientName: ((JSON.parse(r.info) as OAuthClientInformationFull).client_name ?? 'Unbenannter Client').slice(0, 80),
      approvedAt: r.approved_at,
      lastTokenAt: r.last_token,
      activeTokens: Number(r.active),
    }));
  }

  /** Short-lived token for the in-app protocol self-test. Not a real client authorisation. */
  selfTestToken(): string {
    const exists = this.db.prepare('SELECT 1 FROM oauth_clients WHERE client_id = ?').get(SELF_TEST_CLIENT_ID);
    if (!exists)
      this.db
        .prepare('INSERT INTO oauth_clients (client_id, info, created_at) VALUES (?, ?, ?)')
        .run(SELF_TEST_CLIENT_ID, JSON.stringify({ client_id: SELF_TEST_CLIENT_ID, client_name: 'Aline-Selbsttest', redirect_uris: [] }), Date.now());
    return this.issueTokens(SELF_TEST_CLIENT_ID, [MCP_SCOPE], mcpResourceUrl(this.cfg).href, { refresh: false, accessTtlS: 60 }).access_token;
  }

  revokeTokenValue(token: string) {
    this.db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ?').run(Date.now(), sha256(token));
  }
}
