/** OAuth 2.1 consent and connected apps (Supabase Auth as authorization server, e.g. for the MCP connector). */
import { getClient } from './client';

export type ConsentDetails =
  | { kind: 'consent'; clientName: string; clientUri: string; clientId: string; redirectHost: string }
  | { kind: 'redirect'; url: string };

export interface ConnectedApp {
  clientId: string;
  name: string;
  grantedAt: string;
}

async function oauth() {
  return (await getClient()).auth.oauth;
}

export async function getConsent(authorizationId: string): Promise<ConsentDetails> {
  const { data, error } = await (await oauth()).getAuthorizationDetails(authorizationId);
  if (error) throw error;
  if (!data) throw new Error('Keine Anfrage gefunden');
  if ('redirect_url' in data) return { kind: 'redirect', url: data.redirect_url };
  return { kind: 'consent', clientName: data.client.name, clientUri: data.client.uri, clientId: data.client.id, redirectHost: hostOf(data.redirect_uri) };
}

/** Hostname of the redirect target, shown on the consent page so a look-alike client name can't hide where the code goes. */
function hostOf(uri: string): string {
  try {
    return new URL(uri).hostname || uri;
  } catch {
    return uri;
  }
}

export async function approveConsent(id: string): Promise<string> {
  const { data, error } = await (await oauth()).approveAuthorization(id, { skipBrowserRedirect: true });
  if (error) throw error;
  return data!.redirect_url;
}

export async function denyConsent(id: string): Promise<string> {
  const { data, error } = await (await oauth()).denyAuthorization(id, { skipBrowserRedirect: true });
  if (error) throw error;
  return data!.redirect_url;
}

export async function listConnectedApps(): Promise<ConnectedApp[]> {
  const { data, error } = await (await oauth()).listGrants();
  if (error) throw error;
  return (data ?? []).map((g) => ({ clientId: g.client.id, name: g.client.name, grantedAt: g.granted_at }));
}

/** A grant that is already gone (e.g. revoked in an earlier, half-finished attempt). */
const isGrantGone = (e: { status?: number; code?: string }) => e.status === 404 || /not_?found/i.test(e.code ?? '');

/** Revokes the app's access and removes the devices it created. Retrying after a partial failure is safe. */
export async function disconnectApp(clientId: string): Promise<void> {
  const { error } = await (await oauth()).revokeGrant({ clientId });
  if (error && !isGrantGone(error as { status?: number; code?: string })) throw error;
  const c = await getClient();
  const { error: delError } = await c.from('devices').delete().eq('oauth_client_id', clientId);
  if (delError) throw delError;
}
