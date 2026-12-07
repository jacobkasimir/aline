// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { SYNC_TABLES } from '../../shared/sync/schema.ts';
import { createDb, type Db } from './db';

let db: Db;
beforeAll(async () => {
  db = await createDb();
}, 60_000);

describe('sync configuration in Postgres', () => {
  it('mirrors shared/sync/schema.ts exactly (tables, keys, device-local fields)', async () => {
    const { rows } = await db.query<{ tbl: string; key_field: string; local_fields: string[] }>('select tbl, key_field, local_fields from public.sync_tables order by tbl');
    const expected = Object.entries(SYNC_TABLES)
      .map(([tbl, c]) => ({ tbl, key_field: c.key, local_fields: [...c.localFields] }))
      .sort((a, b) => (a.tbl < b.tbl ? -1 : 1));
    expect(rows).toEqual(expected);
  });

  it('mirrors the field merge policies', async () => {
    const { rows } = await db.query<{ tbl: string; field: string; policy: string }>('select tbl, field, policy from public.sync_field_policies');
    const expected = Object.entries(SYNC_TABLES).flatMap(([tbl, c]) => Object.entries(c.policies).map(([field, policy]) => ({ tbl, field, policy })));
    const key = (r: { tbl: string; field: string }) => `${r.tbl}.${r.field}`;
    expect([...rows].sort((a, b) => key(a).localeCompare(key(b)))).toEqual([...expected].sort((a, b) => key(a).localeCompare(key(b))));
  });

  it('has Row Level Security enabled on every table in the public schema', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`,
    );
    expect(rows.length).toBeGreaterThan(8);
    expect(rows.filter((r) => !r.relrowsecurity)).toEqual([]);
  });
});
