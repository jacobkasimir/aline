// @vitest-environment node
/**
 * Server integration tests over real HTTP (in-process Express on an ephemeral port).
 * Devices are simulated with separate cookie jars. MCP is exercised with the official SDK client.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig, type Config } from './config.ts';
import { openDatabase, type DB } from './db/database.ts';
import { createApp } from './http/app.ts';
import { issueSetupCode } from './auth/setup.ts';
import { pruneTombstones } from './sync/store.ts';
import { PROTOCOL_VERSION, UNSET, type SyncOp } from '../../shared/sync/protocol.ts';

let dir: string;
let db: DB;
let cfg: Config;
let server: Server;
let base: string;

function start(dataDir: string) {
  return new Promise<void>((resolve) => {
    let handler: ((req: never, res: never) => void) | null = null;
    server = createServer((req, res) => handler!(req as never, res as never));
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      base = `http://localhost:${port}`;
      cfg = loadConfig({ ALINE_PUBLIC_URL: base, ALINE_DATA_DIR: dataDir, ALINE_STATIC_DIR: '' } as NodeJS.ProcessEnv);
      db = openDatabase(dataDir);
      handler = createApp(db, cfg, () => port) as never;
      resolve();
    });
  });
}
const stop = () => new Promise<void>((r) => server.close(() => { db.close(); r(); }));

class Device {
  cookie = '';
  async req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const res = await fetch(base + path, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', 'x-aline-request': '1', 'x-aline-protocol': String(PROTOCOL_VERSION), ...(this.cookie ? { cookie: this.cookie } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'manual',
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try { json = JSON.parse(text); } catch { /* not json */ }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON access keeps the tests readable
    return { status: res.status, json: json as Record<string, any>, text, headers: res.headers };
  }
}

let n = 0;
const put = (id: string, fields: Record<string, unknown>, base: Record<string, unknown>, baseRev: number | null = null, table = 'tasks'): SyncOp =>
  ({ opId: `op-${++n}-${randomBytes(4).toString('hex')}`, protocol: PROTOCOL_VERSION, table: table as SyncOp['table'], id, kind: 'put', fields, base, snapshot: { id, ...fields }, baseRev, clientTime: Date.now() });
const del = (id: string, baseRev: number | null): SyncOp => ({ opId: `op-${++n}-${randomBytes(4).toString('hex')}`, protocol: PROTOCOL_VERSION, table: 'tasks', id, kind: 'delete', baseRev, clientTime: 0 });
const unsetAll = (f: Record<string, unknown>) => Object.fromEntries(Object.keys(f).map((k) => [k, UNSET]));

async function setupOwner(): Promise<Device> {
  const { code } = issueSetupCode(db);
  const a = new Device();
  const r = await a.req('/api/setup', { method: 'POST', body: { code, deviceName: 'Mac' } });
  expect(r.status).toBe(200);
  return a;
}

async function pair(owner: Device, name: string): Promise<Device> {
  const p = await owner.req('/api/devices/pairings', { method: 'POST' });
  const b = new Device();
  const claim = await b.req('/api/pair/claim', { method: 'POST', body: { secret: p.json.secret, deviceName: name } });
  expect(claim.status).toBe(200);
  const v = await owner.req(`/api/devices/pairings/${p.json.id}`);
  expect(v.json).toMatchObject({ status: 'claimed', deviceName: name, verifyCode: claim.json.verifyCode });
  expect((await b.req('/api/pair/finish', { method: 'POST', body: { claimToken: claim.json.claimToken } })).json.state).toBe('waiting');
  await owner.req(`/api/devices/pairings/${p.json.id}/decision`, { method: 'POST', body: { approve: true } });
  const fin = await b.req('/api/pair/finish', { method: 'POST', body: { claimToken: claim.json.claimToken } });
  expect(fin.json.state).toBe('completed');
  return b;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aline-test-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  if (server?.listening) await stop();
  await start(mkdtempSync(join(dir, 'd-')));
});

describe('setup and authentication', () => {
  it('health exposes no data and reports that setup is required', async () => {
    const r = await new Device().req('/api/health');
    expect(r.json).toMatchObject({ service: 'aline-sync', setupRequired: true, protocol: 1 });
    expect(Object.keys(r.json).sort()).toEqual(['ok', 'protocol', 'serverId', 'serverName', 'service', 'setupRequired']);
  });

  it('opening the server first grants nothing; a wrong code is rejected; a code works once', async () => {
    const x = new Device();
    expect((await x.req('/api/setup', { method: 'POST', body: { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', deviceName: 'x' } })).status).toBe(400);
    const { code } = issueSetupCode(db);
    expect((await x.req('/api/setup', { method: 'POST', body: { code, deviceName: 'Mac' } })).status).toBe(200);
    expect((await new Device().req('/api/setup', { method: 'POST', body: { code, deviceName: 'Evil' } })).status).toBe(409);
  });

  it('unauthenticated clients cannot read or write sync data', async () => {
    const x = new Device();
    expect((await x.req('/api/sync/pull?since=0')).status).toBe(401);
    expect((await x.req('/api/sync/push', { method: 'POST', body: { ops: [] } })).status).toBe(401);
  });

  it('state-changing requests need the CSRF header and a same-origin Origin', async () => {
    const a = await setupOwner();
    expect((await a.req('/api/devices/pairings', { method: 'POST', headers: { 'x-aline-request': '' } })).status).toBe(403);
    expect((await a.req('/api/devices/pairings', { method: 'POST', headers: { origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('rejects foreign Host headers (DNS rebinding)', async () => {
    // fetch() cannot override Host, so use a raw request.
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(base);
      request({ host: '127.0.0.1', port: u.port, path: '/api/health', headers: { host: 'attacker.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject).end();
    });
    expect(status).toBe(403);
  });

  it('rejects other protocol versions with a clear code', async () => {
    const a = await setupOwner();
    const r = await a.req('/api/sync/pull?since=0', { headers: { 'x-aline-protocol': '99' } });
    expect(r.status).toBe(426);
    expect(r.json.error).toBe('protocol-mismatch');
  });

  it('session cookie is HttpOnly, SameSite=Strict and scoped to /api', async () => {
    const { code } = issueSetupCode(db);
    const res = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aline-request': '1' }, body: JSON.stringify({ code, deviceName: 'Mac' }) });
    const c = res.headers.get('set-cookie')!;
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/SameSite=Strict/);
    expect(c).toMatch(/Path=\/api/);
  });
});

describe('pairing', () => {
  it('pairs with confirmation and the code cannot be reused', async () => {
    const a = await setupOwner();
    const p = await a.req('/api/devices/pairings', { method: 'POST' });
    expect(p.json.url).toContain('#pair=');
    expect(p.json.qrSvg).toContain('<svg');
    const b = new Device();
    const claim = await b.req('/api/pair/claim', { method: 'POST', body: { secret: p.json.secret, deviceName: 'iPhone' } });
    expect(claim.status).toBe(200);
    // A second claim with the same secret fails.
    expect((await new Device().req('/api/pair/claim', { method: 'POST', body: { secret: p.json.secret, deviceName: 'Evil' } })).status).toBe(400);
    await a.req(`/api/devices/pairings/${p.json.id}/decision`, { method: 'POST', body: { approve: true } });
    expect((await b.req('/api/pair/finish', { method: 'POST', body: { claimToken: claim.json.claimToken } })).json.state).toBe('completed');
    expect((await b.req('/api/sync/status')).status).toBe(200);
    // Claim token is single-use.
    expect((await new Device().req('/api/pair/finish', { method: 'POST', body: { claimToken: claim.json.claimToken } })).status).toBe(400);
  });

  it('rejects an expired pairing code', async () => {
    const a = await setupOwner();
    const p = await a.req('/api/devices/pairings', { method: 'POST' });
    db.prepare('UPDATE pairings SET expires_at = ?').run(Date.now() - 1);
    const r = await new Device().req('/api/pair/claim', { method: 'POST', body: { secret: p.json.secret, deviceName: 'x' } });
    expect(r.json.error).toBe('expired');
  });

  it('a rejected pairing grants nothing', async () => {
    const a = await setupOwner();
    const p = await a.req('/api/devices/pairings', { method: 'POST' });
    const b = new Device();
    const claim = await b.req('/api/pair/claim', { method: 'POST', body: { secret: p.json.secret, deviceName: 'x' } });
    await a.req(`/api/devices/pairings/${p.json.id}/decision`, { method: 'POST', body: { approve: false } });
    expect((await b.req('/api/pair/finish', { method: 'POST', body: { claimToken: claim.json.claimToken } })).json.state).toBe('rejected');
    expect((await b.req('/api/sync/status')).status).toBe(401);
  });

  it('revoked devices lose access immediately', async () => {
    const a = await setupOwner();
    const b = await pair(a, 'iPhone');
    const list = await a.req('/api/devices');
    const phone = list.json.devices.find((d: { name: string }) => d.name === 'iPhone');
    await a.req(`/api/devices/${phone.id}`, { method: 'DELETE' });
    const r = await b.req('/api/sync/pull?since=0');
    expect(r.status).toBe(401);
    expect(r.json.error).toBe('revoked');
  });
});

describe('sync protocol', () => {
  it('a task created on one device reaches the other; offline completion comes back', async () => {
    const mac = await setupOwner();
    const phone = await pair(mac, 'iPhone');
    const f = { title: 'Steuer', status: 'open', updatedAt: 1 };
    const pushed = await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', f, unsetAll(f))] } });
    expect(pushed.json.results[0].status).toBe('applied');
    const pulled = await phone.req('/api/sync/pull?since=0');
    expect(pulled.json.changes).toEqual([expect.objectContaining({ table: 'tasks', id: 't1', deleted: false, data: { id: 't1', ...f } })]);
    const rev = pulled.json.changes[0].rev;
    await phone.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', { status: 'done', updatedAt: 2 }, { status: 'open', updatedAt: 1 }, rev)] } });
    const back = await mac.req(`/api/sync/pull?since=${pushed.json.results[0].rev}`);
    expect(back.json.changes[0].data.status).toBe('done');
  });

  it('a retried operation (lost response) has no double effect', async () => {
    const mac = await setupOwner();
    const o = put('tx1', { amountMinor: 1234, type: 'expense', currency: 'EUR' }, unsetAll({ amountMinor: 0, type: 0, currency: 0 }), null, 'transactions');
    const first = await mac.req('/api/sync/push', { method: 'POST', body: { ops: [o] } });
    const again = await mac.req('/api/sync/push', { method: 'POST', body: { ops: [o] } });
    expect(first.json.results[0].status).toBe('applied');
    expect(again.json.results[0]).toMatchObject({ status: 'duplicate', rev: first.json.results[0].rev });
    const all = await mac.req('/api/sync/pull?since=0');
    expect(all.json.changes.filter((c: { table: string }) => c.table === 'transactions')).toHaveLength(1);
  });

  it('a retried additive-looking habit change is applied once', async () => {
    const mac = await setupOwner();
    const id = 'h1|day|2026-12-01';
    const create = put(id, { habitId: 'h1', kind: 'day', date: '2026-12-01', values: { m: 1 } }, unsetAll({ habitId: 0, kind: 0, date: 0, values: 0 }), null, 'habitLogs');
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [create] } });
    const inc = put(id, { values: { m: 2 } }, { values: { m: 1 } }, null, 'habitLogs');
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [inc] } });
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [inc] } });
    const all = await mac.req('/api/sync/pull?since=0');
    expect(all.json.changes[0].data.values).toEqual({ m: 2 });
  });

  it('different fields merge; the same field produces a conflict that can be resolved', async () => {
    const mac = await setupOwner();
    const phone = await pair(mac, 'iPhone');
    const f = { title: 'Alt', priority: 'low' };
    const c = await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', f, unsetAll(f))] } });
    const rev = c.json.results[0].rev;
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', { title: 'Mac' }, { title: 'Alt' }, rev)] } });
    const r = await phone.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', { title: 'Handy', priority: 'high' }, { title: 'Alt', priority: 'low' }, rev)] } });
    expect(r.json.results[0].status).toBe('conflict');
    const state = (await phone.req('/api/sync/pull?since=0')).json.changes[0].data;
    expect(state).toMatchObject({ title: 'Mac', priority: 'high' });
    const conflicts = (await mac.req('/api/sync/conflicts')).json.conflicts;
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: 'field', deviceName: 'iPhone', fields: { title: { server: 'Mac', device: 'Handy', base: 'Alt' } } });
    await mac.req(`/api/sync/conflicts/${conflicts[0].id}/resolve`, { method: 'POST', body: { choice: 'device' } });
    expect((await mac.req('/api/sync/pull?since=0')).json.changes[0].data.title).toBe('Handy');
    expect((await mac.req('/api/sync/conflicts')).json.conflicts).toHaveLength(0);
  });

  it('deletions propagate and an offline edit cannot resurrect them silently', async () => {
    const mac = await setupOwner();
    const phone = await pair(mac, 'iPhone');
    const f = { title: 'X', status: 'open' };
    const rev = (await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', f, unsetAll(f))] } })).json.results[0].rev;
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [del('t1', rev)] } });
    const pulled = (await phone.req('/api/sync/pull?since=0')).json.changes;
    expect(pulled[0]).toMatchObject({ id: 't1', deleted: true });
    expect(pulled[0].data).toBeUndefined();
    // Phone was offline and edited the old version.
    const r = await phone.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', { status: 'done' }, { status: 'open' }, rev)] } });
    expect(r.json.results[0].status).toBe('conflict');
    expect((await phone.req('/api/sync/pull?since=0')).json.changes[0].deleted).toBe(true);
    const conflict = (await mac.req('/api/sync/conflicts')).json.conflicts[0];
    expect(conflict).toMatchObject({ kind: 'edit-deleted', snapshot: { id: 't1', status: 'done' } });
    await mac.req(`/api/sync/conflicts/${conflict.id}/resolve`, { method: 'POST', body: { choice: 'restore' } });
    expect((await mac.req('/api/sync/pull?since=0')).json.changes[0]).toMatchObject({ deleted: false, data: { status: 'done' } });
  });

  it('expired cursors are rejected after tombstones were pruned (no silent acceptance)', async () => {
    const mac = await setupOwner();
    const f = { title: 'X' };
    const rev = (await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', f, unsetAll(f))] } })).json.results[0].rev;
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t2', f, unsetAll(f))] } });
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [del('t1', rev)] } });
    db.prepare('UPDATE entities SET updated_at = 0 WHERE deleted = 1').run();
    expect(pruneTombstones(db, 30)).toBe(1);
    expect((await mac.req(`/api/sync/pull?since=${rev}`)).status).toBe(410);
    expect((await mac.req('/api/sync/pull?since=0')).status).toBe(200);
  });

  it('data survives a server restart', async () => {
    const mac = await setupOwner();
    const f = { title: 'bleibt' };
    await mac.req('/api/sync/push', { method: 'POST', body: { ops: [put('t1', f, unsetAll(f))] } });
    const dataDir = cfg.dataDir;
    await stop();
    await start(dataDir);
    const r = await mac.req('/api/sync/pull?since=0');
    expect(r.status).toBe(200);
    expect(r.json.changes[0].data.title).toBe('bleibt');
  });

  it('rejects malformed operations without storing them', async () => {
    const mac = await setupOwner();
    const r = await mac.req('/api/sync/push', { method: 'POST', body: { ops: [{ ...put('t1', { a: 1 }, {}), table: 'sqlite_master' }] } });
    expect(r.json.results[0]).toMatchObject({ status: 'rejected', reason: 'table' });
  });
});

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

const b64url = (b: Buffer) => b.toString('base64url');

async function oauthToken(owner: Device): Promise<{ access: string; refresh: string; clientId: string }> {
  const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Test-Client', redirect_uris: ['http://127.0.0.1:9999/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
  expect(reg.status).toBe(201);
  const client = (await reg.json()) as { client_id: string };
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const authUrl = new URL(`${base}/authorize`);
  Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9999/callback', code_challenge: challenge, code_challenge_method: 'S256', state: 'st', resource: `${base}/mcp` }).forEach(([k, v]) => authUrl.searchParams.set(k, v));
  const auth = await fetch(authUrl, { redirect: 'manual' });
  expect(auth.status).toBe(302);
  const consent = new URL(auth.headers.get('location')!, base);
  expect(consent.pathname).toBe('/oauth/consent');
  const requestId = consent.searchParams.get('request')!;
  const page = await (await fetch(consent)).text();
  expect(page).toContain('keine Tools');
  expect(((await (await fetch(`${base}/oauth/consent/status?request=${requestId}`)).json()) as { state: string }).state).toBe('pending');
  const pending = (await owner.req('/api/mcp/status')).json.pendingRequests;
  expect(pending[0]).toMatchObject({ clientName: 'Test-Client', redirectHost: '127.0.0.1:9999' });
  await owner.req(`/api/mcp/requests/${pending[0].id}/decision`, { method: 'POST', body: { approve: true } });
  const done = (await (await fetch(`${base}/oauth/consent/status?request=${requestId}`)).json()) as { redirect: string };
  const cb = new URL(done.redirect);
  expect(cb.searchParams.get('state')).toBe('st');
  const code = cb.searchParams.get('code')!;
  const tok = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9999/callback', resource: `${base}/mcp` }) });
  const tj = (await tok.json()) as { access_token: string; refresh_token: string; expires_in: number };
  expect(tok.status).toBe(200);
  expect(tj.expires_in).toBe(3600);
  // The authorization code is single-use.
  const replay = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: 'http://127.0.0.1:9999/callback' }) });
  expect(replay.status).toBe(400);
  return { access: tj.access_token, refresh: tj.refresh_token, clientId: client.client_id };
}

async function connect(token: string) {
  const client = new Client({ name: 'vitest-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  return client;
}

describe('MCP', () => {
  it('is disabled by default', async () => {
    const r = await fetch(`${base}/mcp`, { method: 'POST' });
    expect(r.status).toBe(503);
  });

  it('requires a bearer token and advertises protected-resource metadata', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
    const meta = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe(`${base}/mcp`);
  });

  it('completes OAuth (PKCE, owner consent) and a real MCP handshake with no tools and no data', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    // Personal data exists on the server …
    const f = { title: 'Geheime Notiz' };
    await owner.req('/api/sync/push', { method: 'POST', body: { ops: [put('n1', f, unsetAll(f), null, 'notes')] } });
    const { access } = await oauthToken(owner);
    const client = await connect(access);
    expect(client.getServerVersion()).toMatchObject({ name: 'aline' });
    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
    expect(client.getInstructions()).toContain('keine Tools');
    expect((await client.listTools()).tools).toEqual([]);
    await expect(client.callTool({ name: 'get_all_data', arguments: {} })).rejects.toThrow(/Unknown tool/);
    // … but is not reachable as resources or prompts.
    await expect(client.listResources()).rejects.toThrow();
    await expect(client.listPrompts()).rejects.toThrow();
    await client.close();
    const status = (await owner.req('/api/mcp/status')).json;
    expect(status.lastInitialize).toMatchObject({ clientName: 'vitest-client', ok: true });
    expect(status.toolCount).toBe(0);
    expect(status.clients).toHaveLength(1);
  });

  it('keeps sync and MCP credentials separate', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const { access } = await oauthToken(owner);
    // MCP token does not open the sync API.
    const syncWithMcp = await fetch(`${base}/api/sync/pull?since=0`, { headers: { authorization: `Bearer ${access}`, 'x-aline-protocol': '1' } });
    expect(syncWithMcp.status).toBe(401);
    // Device session cookie does not open /mcp.
    const mcpWithCookie = await fetch(`${base}/mcp`, { method: 'POST', headers: { cookie: owner.cookie, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(mcpWithCookie.status).toBe(401);
  });

  it('revoked clients and disabled MCP stop working; errors leak no secrets', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const { access, clientId } = await oauthToken(owner);
    await owner.req(`/api/mcp/clients/${clientId}`, { method: 'DELETE' });
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain(access);
  });

  it('rotates refresh tokens and treats reuse as theft', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const { refresh, clientId } = await oauthToken(owner);
    const body = (t: string) => new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t, client_id: clientId });
    const first = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body(refresh) });
    expect(first.status).toBe(200);
    const next = (await first.json()) as { access_token: string };
    const reuse = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body(refresh) });
    expect(reuse.status).toBe(400);
    // Reuse revoked everything of that client, including the fresh access token.
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${next.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(r.status).toBe(401);
  });

  it('refuses non-HTTPS, non-loopback redirect URIs at registration', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'x', redirect_uris: ['http://evil.example/cb'], token_endpoint_auth_method: 'none' }) });
    expect(reg.status).toBe(400);
  });

  it('the in-app self-test performs a real handshake without exposing a token', async () => {
    const owner = await setupOwner();
    await owner.req('/api/mcp/enabled', { method: 'POST', body: { enabled: true } });
    const r = await owner.req('/api/mcp/self-test', { method: 'POST' });
    expect(r.json).toMatchObject({ ok: true, toolCount: 0, unknownToolRejected: true, serverInfo: { name: 'aline' } });
    expect(r.text).not.toMatch(/token/i);
    const st = (await owner.req('/api/mcp/status')).json;
    expect(st.lastSelfTest).toBeTruthy();
    expect(st.lastInitialize).toBeNull(); // a self-test is not a client connection
  });
});

describe('MCP over stdio (local clients)', () => {
  it('performs a handshake with the same server definition and writes nothing but protocol to stdout', async () => {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['server/src/main.ts', 'mcp-stdio'],
      env: { ...process.env, ALINE_DATA_DIR: cfg.dataDir, ALINE_PUBLIC_URL: base } as Record<string, string>,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1' });
    await client.connect(transport);
    expect(client.getServerVersion()).toMatchObject({ name: 'aline' });
    expect((await client.listTools()).tools).toEqual([]);
    await client.close();
  }, 20_000);
});
