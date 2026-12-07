import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../../supabase/functions/mcp/lib/server.ts';
import type { Store } from '../../supabase/functions/mcp/lib/store.ts';
import { tools } from '../../supabase/functions/mcp/lib/tools/index.ts';
import { createEnv, type Env } from './helpers';

let env: Env;
let client: Client;

async function connect(store: Store): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await buildServer(store).connect(serverSide);
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(clientSide);
  return c;
}

beforeEach(async () => {
  env = await createEnv(tools);
  client = await connect(env.store);
}, 60_000);
afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
});

type Text = { type: string; text: string };

describe('buildServer', () => {
  it('lists all tools', async () => {
    const { tools: listed } = await client.listTools();
    expect(listed.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of listed) {
      expect(t.annotations, t.name).toBeDefined();
      expect(t.title, t.name).toBeTruthy();
      expect(t.description, t.name).toBeTruthy();
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('tool result is JSON text plus structuredContent', async () => {
    const r = await client.callTool({ name: 'create_task', arguments: { title: 'Einkaufen' } });
    expect(r.isError).toBeFalsy();
    const [c] = r.content as Text[];
    expect(c!.type).toBe('text');
    const parsed = JSON.parse(c!.text) as { id: string };
    expect(parsed.id).toEqual(expect.any(String));
    expect(r.structuredContent).toEqual(parsed);

    // Arrays are wrapped, since structuredContent must be an object.
    const list = await client.callTool({ name: 'list_tasks', arguments: {} });
    const items = JSON.parse((list.content as Text[])[0]!.text) as { id: string }[];
    expect(items.map((t) => t.id)).toContain(parsed.id);
    expect(list.structuredContent).toEqual({ result: items });
  });

  it('ToolError becomes isError result', async () => {
    const r = await client.callTool({ name: 'create_task', arguments: { title: 'X', projectId: 'nope' } });
    expect(r.isError).toBe(true);
    const text = (r.content as Text[])[0]!.text;
    expect(text).toMatch(/project/i);
    expect(text).not.toMatch(/internal error/);
  });

  it('unexpected error becomes "internal error" without a stack trace', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: Store = { ...env.store, list: async () => { throw new Error('db exploded at secret.ts:42'); } };
    const c = await connect(broken);
    try {
      const r = await c.callTool({ name: 'get_overview', arguments: {} });
      expect(r.isError).toBe(true);
      const text = (r.content as Text[]).map((x) => x.text).join('\n');
      expect(text).toBe('internal error');
      expect(text).not.toMatch(/exploded|secret|at /);
    } finally {
      await c.close();
    }
  });

  it('invalid args are rejected by schema', async () => {
    const r = await client.callTool({ name: 'create_task', arguments: { title: 42 } });
    expect(r.isError).toBe(true);
    expect((r.content as Text[])[0]!.text).toMatch(/validation/i);
    expect((await env.store.list('tasks')).length).toBe(0);
  });

  it('applies schema defaults before running the tool', async () => {
    const r = await client.callTool({ name: 'create_task', arguments: { title: 'Y' } });
    const { id } = r.structuredContent as { id: string };
    expect((await env.store.get('tasks', id))!.data).toMatchObject({ status: 'open', priority: 'medium' });
  });
});
