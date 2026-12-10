import { beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '../../supabase/functions/mcp/lib/store.ts';
import { tools } from '../../supabase/functions/mcp/lib/tools/index.ts';
import { createEnv, type Env } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await createEnv(tools);
  await env.seed('categories', 'c-exp', { name: 'Essen', kind: 'expense', order: 1, archived: false });
  await env.seed('categories', 'c-inc', { name: 'Gehalt', kind: 'income', order: 2, archived: false });
}, 60_000);

const base = { type: 'expense', title: ' Kaffee ', date: '2026-12-07' };

describe('create_transaction', () => {
  it('converts amount', async () => {
    const { id } = (await env.call('create_transaction', { ...base, amount: 19.99, categoryId: 'c-exp', notes: 'x' })) as { id: string };
    const row = await env.row('transactions', id);
    expect(row!.data).toMatchObject({ amountMinor: 1999, currency: 'EUR', title: 'Kaffee', categoryId: 'c-exp', type: 'expense', date: '2026-12-07', notes: 'x' });
    expect(await env.store.list('transactions')).toEqual([]);
  });

  it('uses the default currency from settings and honours explicit ones', async () => {
    await env.seed('settings', 'app', { currency: 'USD' });
    const a = (await env.call('create_transaction', { ...base, amount: 5 })) as { id: string };
    expect((await env.row('transactions', a.id))!.data).toMatchObject({ currency: 'USD', amountMinor: 500, categoryId: null });
    const b = (await env.call('create_transaction', { ...base, amount: 1000, currency: 'JPY' })) as { id: string };
    expect((await env.row('transactions', b.id))!.data).toMatchObject({ currency: 'JPY', amountMinor: 1000 });
    await expect(env.call('create_transaction', { ...base, amount: 1, currency: 'xx' })).rejects.toThrow(ToolError);
  });

  it('rejects 0, negative and wrong-kind category', async () => {
    await expect(env.call('create_transaction', { ...base, amount: 0 })).rejects.toThrow();
    await expect(env.call('create_transaction', { ...base, amount: -3 })).rejects.toThrow();
    await expect(env.call('create_transaction', { ...base, amount: 3, categoryId: 'c-inc' })).rejects.toThrow(ToolError);
    await expect(env.call('create_transaction', { ...base, amount: 3, categoryId: 'nope' })).rejects.toThrow('category not found: nope');
    await expect(env.call('create_transaction', { ...base, amount: 1e300 })).rejects.toThrow(ToolError);
  });
});

describe('tool list', () => {
  it('no finance read tool exists', () => {
    const bad = tools.filter((t) => /transaction|budget|recurring/.test(t.name) && t.name !== 'create_transaction');
    expect(bad).toEqual([]);
    expect(tools.find((t) => t.name === 'create_transaction')!.description).toMatch(/can not read, change or delete/i);
  });
  it('contains all groups with unique names', () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of ['get_overview', 'search_notes', 'list_tasks', 'link_items', 'list_habits', 'create_transaction']) expect(names).toContain(n);
  });
});
