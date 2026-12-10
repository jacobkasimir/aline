// Tells tokens issued to an OAuth client (e.g. Claude via the MCP connector) apart from the app's own sessions.
// Call this only AFTER the token has been verified (auth.getUser or JWKS): it just reads the claims.

/** True when the JWT carries a `client_id` claim. Unreadable claims count as OAuth (fail closed). */
export function isOAuthClientToken(token: string): boolean {
  const part = token.split('.')[1];
  if (!part) return true;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!claims || typeof claims !== 'object') return true;
    return 'client_id' in claims && (claims as { client_id?: unknown }).client_id != null;
  } catch {
    return true;
  }
}
