import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const oauth = {
  getAuthorizationDetails: vi.fn(),
  approveAuthorization: vi.fn(),
  denyAuthorization: vi.fn(),
  listGrants: vi.fn(),
  revokeGrant: vi.fn(),
};
const deleteEq = vi.fn();
const client = { auth: { oauth }, from: vi.fn(() => ({ delete: () => ({ eq: deleteEq }) })) };
vi.mock('./client', () => ({ getClient: async () => client }));

import { approveConsent, denyConsent, disconnectApp, getConsent, listConnectedApps } from './oauth';

beforeEach(() => {
  calls.length = 0;
  Object.values(oauth).forEach((f) => f.mockReset());
  deleteEq.mockReset();
  client.from.mockClear();
});

describe('oauth', () => {
  it('getConsent returns client details', async () => {
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { authorization_id: 'a', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', client: { id: 'c1', name: 'Claude', uri: 'https://claude.ai' } }, error: null });
    expect(await getConsent('a')).toEqual({ kind: 'consent', clientName: 'Claude', clientUri: 'https://claude.ai', clientId: 'c1', redirectHost: 'claude.ai' });
  });
  it('getConsent returns redirect when already consented', async () => {
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: 'https://x/cb?code=1' }, error: null });
    expect(await getConsent('a')).toEqual({ kind: 'redirect', url: 'https://x/cb?code=1' });
  });
  it('getConsent throws on error', async () => {
    oauth.getAuthorizationDetails.mockResolvedValue({ data: null, error: new Error('nope') });
    await expect(getConsent('a')).rejects.toThrow('nope');
  });
  it('approve and deny skip the browser redirect and return the url', async () => {
    oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: 'u1' }, error: null });
    oauth.denyAuthorization.mockResolvedValue({ data: { redirect_url: 'u2' }, error: null });
    expect(await approveConsent('a')).toBe('u1');
    expect(await denyConsent('a')).toBe('u2');
    expect(oauth.approveAuthorization).toHaveBeenCalledWith('a', { skipBrowserRedirect: true });
    expect(oauth.denyAuthorization).toHaveBeenCalledWith('a', { skipBrowserRedirect: true });
  });
  it('listConnectedApps maps grants', async () => {
    oauth.listGrants.mockResolvedValue({ data: [{ client: { id: 'c1', name: 'Claude' }, scopes: [], granted_at: '2026-12-07T10:00:00Z' }], error: null });
    expect(await listConnectedApps()).toEqual([{ clientId: 'c1', name: 'Claude', grantedAt: '2026-12-07T10:00:00Z' }]);
  });
  it('disconnectApp revokes the grant first, then deletes devices', async () => {
    oauth.revokeGrant.mockImplementation(async () => { calls.push('revoke'); return { data: {}, error: null }; });
    deleteEq.mockImplementation(async () => { calls.push('delete'); return { error: null }; });
    await disconnectApp('c1');
    expect(oauth.revokeGrant).toHaveBeenCalledWith({ clientId: 'c1' });
    expect(client.from).toHaveBeenCalledWith('devices');
    expect(deleteEq).toHaveBeenCalledWith('oauth_client_id', 'c1');
    expect(calls).toEqual(['revoke', 'delete']);
  });
  it('disconnectApp treats an already revoked grant as success and still deletes devices', async () => {
    oauth.revokeGrant.mockResolvedValue({ data: null, error: Object.assign(new Error('not found'), { status: 404 }) });
    deleteEq.mockResolvedValue({ error: null });
    await disconnectApp('c1');
    expect(deleteEq).toHaveBeenCalledWith('oauth_client_id', 'c1');
  });
  it('disconnectApp does not delete devices when revoking fails', async () => {
    oauth.revokeGrant.mockResolvedValue({ data: null, error: new Error('x') });
    await expect(disconnectApp('c1')).rejects.toThrow();
    expect(deleteEq).not.toHaveBeenCalled();
  });
});
