// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isOAuthClientToken } from '../../supabase/functions/_shared/oauth.ts';

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url(claims)}.sig`;

describe('isOAuthClientToken', () => {
  it('app session token is not an OAuth client token', () => {
    expect(isOAuthClientToken(jwt({ sub: 'u', role: 'authenticated', session_id: 's' }))).toBe(false);
  });
  it('token with client_id claim is an OAuth client token', () => {
    expect(isOAuthClientToken(jwt({ sub: 'u', role: 'authenticated', client_id: 'c1' }))).toBe(true);
  });
  it('handles base64url characters and missing padding', () => {
    expect(isOAuthClientToken(jwt({ sub: 'ü?>~', client_id: 'ÿ>>>?' }))).toBe(true);
    expect(isOAuthClientToken(jwt({ sub: 'ü?>~x' }))).toBe(false);
  });
  it('fails closed on unreadable claims', () => {
    expect(isOAuthClientToken('not-a-jwt')).toBe(true);
    expect(isOAuthClientToken('a.%%%.c')).toBe(true);
  });
});
