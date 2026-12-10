/**
 * In-process Postgres (PGlite) with a minimal stand-in for Supabase's auth schema and roles,
 * so the real migrations in supabase/migrations can be applied and tested — RLS included.
 * The cron migration needs pg_cron/pg_net/vault, which only exist on Supabase; it is skipped.
 */
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(import.meta.dirname, '../../supabase/migrations');

const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $fn$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
$fn$;
create function auth.jwt() returns jsonb language sql stable as $fn$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$fn$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create publication supabase_realtime;
`;

export type Db = PGlite;

export async function createDb(): Promise<Db> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    if (f.includes('_cron')) continue;
    await db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  return db;
}

export async function addUser(db: Db, id: string, email = `${id.slice(0, 8)}@example.test`) {
  await db.query('insert into auth.users (id, email) values ($1, $2)', [id, email]);
}

type Role = 'authenticated' | 'anon' | 'service_role';

/** Runs `fn` as a signed-in user (role authenticated + JWT claims), like PostgREST does. */
export async function asUser<T>(
  db: Db,
  uid: string | null,
  fn: () => Promise<T>,
  role: Role = uid ? 'authenticated' : 'anon',
  extraClaims: Record<string, unknown> = {},
): Promise<T> {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [uid ? JSON.stringify({ sub: uid, role, ...extraClaims }) : '']);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

/** Calls a public function with JSON-encoded object arguments. */
export async function rpc<T = unknown>(db: Db, fn: string, args: unknown[]): Promise<T> {
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await db.query<{ r: T }>(`select public.${fn}(${params}) as r`, args.map((a) => (a !== null && typeof a === 'object' ? JSON.stringify(a) : a)));
  return r.rows[0]!.r;
}
