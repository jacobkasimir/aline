-- Aline cloud sync (protocol 1).
--
-- One generic table mirrors the synchronised local tables (shared/sync/schema.ts). Every write
-- gets a per-user, strictly increasing revision from a trigger; devices pull "everything after
-- revision X". Pushes run through sync_push(), which validates each operation, makes it
-- idempotent (sync_ops) and merges it field by field with the rules of shared/sync/merge.ts
-- (ported 1:1 below; tests/sql/merge.test.ts checks both implementations against each other).
--
-- Security: Row Level Security on every table; each policy is restricted to auth.uid().
-- The user-facing functions are SECURITY INVOKER, so RLS also applies to every statement inside
-- them. Only two small helpers are SECURITY DEFINER (revision counter, state lock); they act on
-- the caller's own row only.

-- ---------------------------------------------------------------------------
-- Configuration (generated from shared/sync/schema.ts; tests/sql/schema.test.ts keeps them equal)
-- ---------------------------------------------------------------------------

create table public.sync_tables (
  tbl text primary key,
  key_field text not null,
  local_fields text[] not null default '{}'
);

create table public.sync_field_policies (
  tbl text not null references public.sync_tables (tbl),
  field text not null,
  policy text not null check (policy in ('value', 'max', 'immutable', 'map')),
  primary key (tbl, field)
);

insert into public.sync_tables (tbl, key_field, local_fields) values
  ('settings', 'id', array['notificationsEnabled', 'lastBackupAt', 'backupReminderDays', 'onboardingDone', 'haptics']::text[]),
  ('days', 'date', array[]::text[]),
  ('projects', 'id', array[]::text[]),
  ('tasks', 'id', array[]::text[]),
  ('taskSeries', 'id', array[]::text[]),
  ('reminders', 'id', array['notifiedAt']::text[]),
  ('habitGroups', 'id', array['collapsed']::text[]),
  ('habits', 'id', array[]::text[]),
  ('habitLogs', 'id', array[]::text[]),
  ('noteFolders', 'id', array['collapsed']::text[]),
  ('notes', 'id', array['rev']::text[]),
  ('noteTemplates', 'id', array[]::text[]),
  ('categories', 'id', array[]::text[]),
  ('transactions', 'id', array[]::text[]),
  ('recurring', 'id', array[]::text[]),
  ('planned', 'id', array[]::text[]),
  ('budgets', 'id', array[]::text[]),
  ('links', 'id', array[]::text[]);

insert into public.sync_field_policies (tbl, field, policy) values
  ('settings', 'updatedAt', 'max'),
  ('settings', 'dismissedSuggestions', 'map'),
  ('days', 'updatedAt', 'max'),
  ('projects', 'createdAt', 'immutable'),
  ('projects', 'updatedAt', 'max'),
  ('tasks', 'createdAt', 'immutable'),
  ('tasks', 'updatedAt', 'max'),
  ('tasks', 'occurrenceKey', 'immutable'),
  ('tasks', 'seriesId', 'immutable'),
  ('tasks', 'occurrenceDate', 'immutable'),
  ('taskSeries', 'createdAt', 'immutable'),
  ('taskSeries', 'updatedAt', 'max'),
  ('taskSeries', 'generatedThrough', 'max'),
  ('reminders', 'createdAt', 'immutable'),
  ('reminders', 'updatedAt', 'max'),
  ('habitGroups', 'createdAt', 'immutable'),
  ('habitGroups', 'updatedAt', 'max'),
  ('habits', 'createdAt', 'immutable'),
  ('habits', 'updatedAt', 'max'),
  ('habitLogs', 'updatedAt', 'max'),
  ('habitLogs', 'values', 'map'),
  ('habitLogs', 'habitId', 'immutable'),
  ('habitLogs', 'kind', 'immutable'),
  ('habitLogs', 'date', 'immutable'),
  ('noteFolders', 'createdAt', 'immutable'),
  ('noteFolders', 'updatedAt', 'max'),
  ('notes', 'createdAt', 'immutable'),
  ('notes', 'updatedAt', 'max'),
  ('notes', 'properties', 'map'),
  ('noteTemplates', 'createdAt', 'immutable'),
  ('noteTemplates', 'updatedAt', 'max'),
  ('noteTemplates', 'properties', 'map'),
  ('categories', 'createdAt', 'immutable'),
  ('categories', 'updatedAt', 'max'),
  ('transactions', 'createdAt', 'immutable'),
  ('transactions', 'updatedAt', 'max'),
  ('transactions', 'occurrenceKey', 'immutable'),
  ('transactions', 'recurringId', 'immutable'),
  ('recurring', 'createdAt', 'immutable'),
  ('recurring', 'updatedAt', 'max'),
  ('recurring', 'generatedThrough', 'max'),
  ('planned', 'updatedAt', 'max'),
  ('planned', 'occurrenceKey', 'immutable'),
  ('planned', 'recurringId', 'immutable'),
  ('planned', 'scheduledDate', 'immutable'),
  ('budgets', 'updatedAt', 'max'),
  ('budgets', 'month', 'immutable'),
  ('budgets', 'categoryId', 'immutable'),
  ('budgets', 'currency', 'immutable'),
  ('links', 'createdAt', 'immutable'),
  ('links', 'fromKey', 'immutable'),
  ('links', 'toKey', 'immutable');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- A device (browser profile / installed PWA) of an account. Removing the row revokes its sync access.
create table public.devices (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  last_sync_at timestamptz
);
create index devices_user_idx on public.devices (user_id);

-- Per-user revision counter. Realtime publishes this row only (no content), as a "pull now" signal.
create table public.sync_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  last_rev bigint not null default 0,
  -- Revisions below this were pruned (tombstones); older cursors must resync fully.
  min_cursor bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table public.sync_entities (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tbl text not null references public.sync_tables (tbl),
  id text not null check (char_length(id) between 1 and 300),
  -- Synced fields of the record (device-local fields are never stored). Null for tombstones.
  data jsonb,
  deleted boolean not null default false,
  rev bigint not null default 0,
  -- Device that wrote this version (text: devices.id as string).
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, tbl, id),
  check ((deleted and data is null) or (not deleted and data is not null))
);
create index sync_entities_user_rev_idx on public.sync_entities (user_id, rev);
-- Due-reminder lookup for Web Push (see the push migration).
create index sync_entities_reminders_idx on public.sync_entities (user_id)
  where tbl = 'reminders' and not deleted;

-- Processed operation ids (idempotency). The stored result is replayed for a retried operation.
create table public.sync_ops (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  op_id text not null check (char_length(op_id) between 8 and 100),
  device_id text,
  received_at timestamptz not null default now(),
  result jsonb not null,
  primary key (user_id, op_id)
);
create index sync_ops_received_idx on public.sync_ops (received_at);

create table public.sync_conflicts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  tbl text not null references public.sync_tables (tbl),
  entity_id text not null,
  kind text not null check (kind in ('field', 'delete-edit', 'edit-deleted')),
  fields jsonb not null default '{}'::jsonb,
  snapshot jsonb,
  device_id text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text
);
create index sync_conflicts_open_idx on public.sync_conflicts (user_id) where resolved_at is null;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.sync_tables enable row level security;
alter table public.sync_field_policies enable row level security;
alter table public.devices enable row level security;
alter table public.sync_state enable row level security;
alter table public.sync_entities enable row level security;
alter table public.sync_ops enable row level security;
alter table public.sync_conflicts enable row level security;

-- Static configuration: readable by signed-in users, never writable through the API.
create policy "config readable" on public.sync_tables for select to authenticated using (true);
create policy "policies readable" on public.sync_field_policies for select to authenticated using (true);

create policy "own devices: select" on public.devices for select to authenticated using (user_id = (select auth.uid()));
create policy "own devices: insert" on public.devices for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own devices: update" on public.devices for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own devices: delete" on public.devices for delete to authenticated using (user_id = (select auth.uid()));

-- Counter rows are written only by the SECURITY DEFINER helpers below.
create policy "own sync state: select" on public.sync_state for select to authenticated using (user_id = (select auth.uid()));

create policy "own entities: select" on public.sync_entities for select to authenticated using (user_id = (select auth.uid()));
create policy "own entities: insert" on public.sync_entities for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own entities: update" on public.sync_entities for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- No delete policy: deletions are tombstones (deleted = true). Pruning runs as service_role.

create policy "own ops: select" on public.sync_ops for select to authenticated using (user_id = (select auth.uid()));
create policy "own ops: insert" on public.sync_ops for insert to authenticated with check (user_id = (select auth.uid()));

create policy "own conflicts: select" on public.sync_conflicts for select to authenticated using (user_id = (select auth.uid()));
create policy "own conflicts: insert" on public.sync_conflicts for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own conflicts: update" on public.sync_conflicts for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Defence in depth: the anonymous role gets nothing at all.
revoke all on public.sync_tables, public.sync_field_policies, public.devices, public.sync_state,
  public.sync_entities, public.sync_ops, public.sync_conflicts from anon;
-- Signed-in users never write configuration or counters directly.
revoke insert, update, delete, truncate on public.sync_tables, public.sync_field_policies, public.sync_state from authenticated;
revoke delete, truncate on public.sync_entities, public.sync_ops from authenticated;

-- ---------------------------------------------------------------------------
-- Revision counter
-- ---------------------------------------------------------------------------

-- Locks the caller's counter row for the rest of the transaction. All writes of one user are
-- therefore serialised, so revisions become visible strictly in order (pulls never skip one).
create function public.sync_lock_state(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null or (auth.uid() is not null and p_user <> auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.sync_state (user_id) values (p_user) on conflict (user_id) do nothing;
  perform 1 from public.sync_state where user_id = p_user for update;
end;
$$;

create function public.sync_next_rev(p_user uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  r bigint;
begin
  if p_user is null or (auth.uid() is not null and p_user <> auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.sync_state (user_id, last_rev, updated_at) values (p_user, 1, now())
  on conflict (user_id) do update set last_rev = public.sync_state.last_rev + 1, updated_at = now()
  returning last_rev into r;
  return r;
end;
$$;

-- Every insert/update (also a "touch" without content change) gets a fresh revision.
create function public.sync_entities_rev()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.rev := public.sync_next_rev(new.user_id);
  new.updated_at := now();
  return new;
end;
$$;

create trigger sync_entities_rev before insert or update on public.sync_entities
  for each row execute function public.sync_entities_rev();

revoke execute on function public.sync_lock_state(uuid), public.sync_next_rev(uuid) from public, anon;
grant execute on function public.sync_lock_state(uuid), public.sync_next_rev(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Merge rules (port of shared/sync/merge.ts)
-- ---------------------------------------------------------------------------
-- JSON-safe "field absent" marker: {"$unset": true}. Internally a missing key is SQL NULL;
-- JSON null is a real value and differs from "absent", exactly as in the TypeScript version.

create function public.sync_unset() returns jsonb language sql immutable parallel safe
as $$ select '{"$unset": true}'::jsonb $$;

create function public.sync_norm(v jsonb) returns jsonb language sql immutable parallel safe
as $$ select case when v is null or v = '{"$unset": true}'::jsonb then null else v end $$;

-- jsonb equality ignores key order, like canonical() in merge.ts.
create function public.sync_same(a jsonb, b jsonb) returns boolean language sql immutable parallel safe
as $$ select public.sync_norm(a) is not distinct from public.sync_norm(b) $$;

create function public.sync_wire(v jsonb) returns jsonb language sql immutable parallel safe
as $$ select coalesce(public.sync_norm(v), '{"$unset": true}'::jsonb) $$;

-- write(): an absent value removes the key.
create function public.sync_write(obj jsonb, k text, v jsonb) returns jsonb language sql immutable parallel safe
as $$ select case when public.sync_norm(v) is null then coalesce(obj, '{}'::jsonb) - k
                  else coalesce(obj, '{}'::jsonb) || jsonb_build_object(k, v) end $$;

-- maxOf(): bookkeeping fields, the larger value wins; absent/null loses. Strings compare by code point.
create function public.sync_max(a jsonb, b jsonb) returns jsonb language plpgsql immutable parallel safe
as $$
begin
  if public.sync_norm(a) is null or a = 'null'::jsonb then return b; end if;
  if public.sync_norm(b) is null or b = 'null'::jsonb then return a; end if;
  if jsonb_typeof(a) = 'string' and jsonb_typeof(b) = 'string' then
    return case when (a #>> '{}') collate "C" >= (b #>> '{}') collate "C" then a else b end;
  end if;
  if jsonb_typeof(a) = 'number' and jsonb_typeof(b) = 'number' then
    return case when (a #>> '{}')::numeric >= (b #>> '{}')::numeric then a else b end;
  end if;
  return case when a >= b then a else b end;
end;
$$;

create function public.sync_policy(p_tbl text, p_field text) returns text language sql stable parallel safe
set search_path = ''
as $$ select coalesce((select policy from public.sync_field_policies where tbl = p_tbl and field = p_field), 'value') $$;

-- sanitize(): drops device-local fields and absent markers.
create function public.sync_sanitize(p_tbl text, p_data jsonb) returns jsonb language sql stable parallel safe
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  from jsonb_each(case when jsonb_typeof(p_data) = 'object' then p_data else '{}'::jsonb end) e
  where not (e.key = any (coalesce((select t.local_fields from public.sync_tables t where t.tbl = p_tbl), '{}'::text[])))
    and e.value <> '{"$unset": true}'::jsonb
$$;

-- mergeOp(table, current, op, deviceId). `p_cur` is null or {data, deleted, rev, updatedBy}.
-- Returns {kind: create|update|delete|noop|edit-deleted, data?, changed?, conflicts?, preserved?}.
create function public.sync_merge(p_tbl text, p_cur jsonb, p_op jsonb, p_device text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_fields jsonb := coalesce(nullif(p_op -> 'fields', 'null'::jsonb), '{}'::jsonb);
  v_base jsonb := nullif(p_op -> 'base', 'null'::jsonb);
  v_snapshot jsonb;
  v_base_rev bigint := nullif(p_op ->> 'baseRev', '')::bigint;
  v_cur_rev bigint;
  v_cur_data jsonb;
  v_next jsonb;
  v_conflicts jsonb := '{}'::jsonb;
  v_changed boolean := false;
  v_key text;
  v_local text[];
  f text;
  nv jsonb; bv jsonb; sv jsonb; m jsonb;
  nm jsonb; bm jsonb; sm jsonb;
  k text; n jsonb; b jsonb; s jsonb;
  map_changed boolean;
begin
  if v_base is not null and jsonb_typeof(v_base) <> 'object' then v_base := null; end if;
  if jsonb_typeof(v_fields) <> 'object' then v_fields := '{}'::jsonb; end if;

  if p_op ->> 'kind' = 'delete' then
    if p_cur is null or (p_cur ->> 'deleted')::boolean then
      return jsonb_build_object('kind', 'noop');
    end if;
    if (p_cur ->> 'rev')::bigint > coalesce(v_base_rev, 0)
       and (p_cur ->> 'updatedBy') is distinct from p_device
       and nullif(p_cur -> 'data', 'null'::jsonb) is not null then
      return jsonb_build_object('kind', 'delete', 'preserved', p_cur -> 'data');
    end if;
    return jsonb_build_object('kind', 'delete');
  end if;

  v_snapshot := public.sync_sanitize(p_tbl, coalesce(nullif(p_op -> 'snapshot', 'null'::jsonb), v_fields));

  if p_cur is null then
    return jsonb_build_object('kind', 'create', 'data', v_snapshot);
  end if;

  v_cur_rev := (p_cur ->> 'rev')::bigint;

  if (p_cur ->> 'deleted')::boolean then
    -- A fresh creation (every base value absent) or an edit made after seeing the deletion recreates it.
    if not exists (select 1 from jsonb_object_keys(v_fields) as fk where public.sync_norm(v_base -> fk) is not null)
       or (v_base_rev is not null and v_base_rev >= v_cur_rev) then
      return jsonb_build_object('kind', 'create', 'data', v_snapshot);
    end if;
    return jsonb_build_object('kind', 'edit-deleted', 'preserved', v_snapshot);
  end if;

  select key_field, local_fields into v_key, v_local from public.sync_tables where tbl = p_tbl;
  v_cur_data := coalesce(nullif(p_cur -> 'data', 'null'::jsonb), '{}'::jsonb);
  v_next := v_cur_data;

  for f in select jsonb_object_keys(v_fields) loop
    continue when f = any (v_local) or f = v_key;
    nv := v_fields -> f;
    bv := v_base -> f;
    sv := v_next -> f;
    continue when public.sync_same(nv, sv);
    case public.sync_policy(p_tbl, f)
      when 'immutable' then
        if public.sync_norm(sv) is null then
          v_next := public.sync_write(v_next, f, nv);
          v_changed := true;
        end if;
      when 'max' then
        m := public.sync_max(sv, nv);
        if not public.sync_same(m, sv) then
          v_next := public.sync_write(v_next, f, m);
          v_changed := true;
        end if;
      when 'map' then
        nm := case when public.sync_norm(nv) is null or nv = 'null'::jsonb or jsonb_typeof(nv) <> 'object' then '{}'::jsonb else nv end;
        bm := case when public.sync_norm(bv) is null or bv = 'null'::jsonb or jsonb_typeof(bv) <> 'object' then '{}'::jsonb else bv end;
        sm := case when public.sync_norm(sv) is null or sv = 'null'::jsonb or jsonb_typeof(sv) <> 'object' then '{}'::jsonb else sv end;
        map_changed := false;
        for k in select x from (select jsonb_object_keys(nm) as x union select jsonb_object_keys(bm)) keys loop
          n := nm -> k;
          b := bm -> k;
          s := sm -> k;
          continue when public.sync_same(n, b) or public.sync_same(n, s);
          if public.sync_same(s, b) then
            sm := public.sync_write(sm, k, n);
            map_changed := true;
          else
            v_conflicts := v_conflicts || jsonb_build_object(f || '.' || k,
              jsonb_build_object('server', public.sync_wire(s), 'device', public.sync_wire(n), 'base', public.sync_wire(b)));
          end if;
        end loop;
        if map_changed then
          v_next := v_next || jsonb_build_object(f, sm);
          v_changed := true;
        end if;
      else
        if public.sync_same(sv, bv) then
          v_next := public.sync_write(v_next, f, nv);
          v_changed := true;
        else
          v_conflicts := v_conflicts || jsonb_build_object(f,
            jsonb_build_object('server', public.sync_wire(sv), 'device', public.sync_wire(nv), 'base', public.sync_wire(bv)));
        end if;
    end case;
  end loop;

  return jsonb_build_object('kind', 'update', 'data', v_next, 'changed', v_changed, 'conflicts', v_conflicts);
end;
$$;

-- applyFieldValues(): dotted paths address keys of map fields.
create function public.sync_apply_field_values(p_data jsonb, p_values jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_next jsonb := coalesce(p_data, '{}'::jsonb);
  e record;
  dot int;
  f text;
  k text;
  m jsonb;
begin
  for e in select * from jsonb_each(coalesce(p_values, '{}'::jsonb)) loop
    dot := strpos(e.key, '.');
    if dot > 1 then
      f := left(e.key, dot - 1);
      k := substr(e.key, dot + 1);
      m := case when jsonb_typeof(v_next -> f) = 'object' then v_next -> f else '{}'::jsonb end;
      v_next := v_next || jsonb_build_object(f, public.sync_write(m, k, e.value));
    else
      v_next := public.sync_write(v_next, e.key, e.value);
    end if;
  end loop;
  return v_next;
end;
$$;

-- Structural validation (validateOp in the former server). Returns a sanitised reason or null.
create function public.sync_validate_op(op jsonb)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  m jsonb;
begin
  if op is null or jsonb_typeof(op) <> 'object' then return 'not-an-object'; end if;
  if jsonb_typeof(op -> 'opId') is distinct from 'string' or char_length(op ->> 'opId') not between 8 and 100 then return 'op-id'; end if;
  if op -> 'protocol' is distinct from '1'::jsonb then return 'protocol'; end if;
  if jsonb_typeof(op -> 'table') is distinct from 'string' or not exists (select 1 from public.sync_tables where tbl = op ->> 'table') then return 'table'; end if;
  if jsonb_typeof(op -> 'id') is distinct from 'string' or char_length(op ->> 'id') not between 1 and 300 then return 'id'; end if;
  if (op ->> 'kind') is null or (op ->> 'kind') not in ('put', 'delete') or jsonb_typeof(op -> 'kind') <> 'string' then return 'kind'; end if;
  if op -> 'baseRev' is null
     or (op -> 'baseRev' <> 'null'::jsonb
         and (jsonb_typeof(op -> 'baseRev') <> 'number'
              or (op ->> 'baseRev')::numeric <> trunc((op ->> 'baseRev')::numeric)
              or (op ->> 'baseRev')::numeric < 0)) then
    return 'base-rev';
  end if;
  if op ->> 'kind' = 'put' then
    foreach m in array array[op -> 'fields', op -> 'base', op -> 'snapshot'] loop
      if m is not null and jsonb_typeof(m) <> 'object' then return 'shape'; end if;
    end loop;
    if op -> 'fields' is null then return 'fields'; end if;
  end if;
  if octet_length(op::text) > 1048576 then return 'too-large'; end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- API (called by the PWA through PostgREST RPC with the user's JWT)
-- ---------------------------------------------------------------------------

create function public.sync_require_user() returns uuid language plpgsql stable
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  return uid;
end;
$$;

-- Processes one operation (caller holds the state lock). Returns the OpResult.
create function public.sync_process_op(p_user uuid, p_device text, p_op jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_prior jsonb;
  v_reason text;
  v_tbl text;
  v_id text;
  v_row public.sync_entities%rowtype;
  v_cur jsonb;
  v_out jsonb;
  v_result jsonb;
  v_rev bigint;
  v_conflict uuid;
  v_has_conflicts boolean;
begin
  select result into v_prior from public.sync_ops where user_id = p_user and op_id = p_op ->> 'opId';
  if found then
    return v_prior || jsonb_build_object('status', 'duplicate');
  end if;

  v_reason := public.sync_validate_op(p_op);
  if v_reason is not null then
    -- Invalid operations are not recorded (their id may be garbage).
    return jsonb_build_object('opId', coalesce(p_op ->> 'opId', ''), 'status', 'rejected', 'reason', v_reason);
  end if;

  v_tbl := p_op ->> 'table';
  v_id := p_op ->> 'id';
  select * into v_row from public.sync_entities where user_id = p_user and tbl = v_tbl and id = v_id for update;
  if found then
    v_cur := jsonb_build_object('data', v_row.data, 'deleted', v_row.deleted, 'rev', v_row.rev, 'updatedBy', v_row.updated_by);
  end if;

  v_out := public.sync_merge(v_tbl, v_cur, p_op, p_device);

  case v_out ->> 'kind'
    when 'create' then
      insert into public.sync_entities (user_id, tbl, id, data, deleted, updated_by)
      values (p_user, v_tbl, v_id, v_out -> 'data', false, p_device)
      on conflict (user_id, tbl, id) do update set data = excluded.data, deleted = false, updated_by = excluded.updated_by
      returning rev into v_rev;
      v_result := jsonb_build_object('opId', p_op ->> 'opId', 'status', 'applied', 'rev', v_rev);

    when 'update' then
      v_has_conflicts := (v_out -> 'conflicts') <> '{}'::jsonb;
      v_rev := v_row.rev;
      if v_has_conflicts then
        insert into public.sync_conflicts (user_id, tbl, entity_id, kind, fields, snapshot, device_id)
        values (p_user, v_tbl, v_id, 'field', v_out -> 'conflicts', nullif(p_op -> 'snapshot', 'null'::jsonb), p_device)
        returning id into v_conflict;
      end if;
      if (v_out ->> 'changed')::boolean then
        update public.sync_entities set data = v_out -> 'data', deleted = false, updated_by = p_device
        where user_id = p_user and tbl = v_tbl and id = v_id returning rev into v_rev;
      elsif v_has_conflicts then
        -- New revision without change, so every device (incl. the sender) re-pulls the server state.
        update public.sync_entities set updated_at = now()
        where user_id = p_user and tbl = v_tbl and id = v_id returning rev into v_rev;
      end if;
      v_result := jsonb_build_object('opId', p_op ->> 'opId', 'status', case when v_has_conflicts then 'conflict' else 'applied' end, 'rev', v_rev);
      if v_has_conflicts then
        v_result := v_result || jsonb_build_object('conflictIds', jsonb_build_array(v_conflict));
      end if;

    when 'delete' then
      if v_out ? 'preserved' then
        insert into public.sync_conflicts (user_id, tbl, entity_id, kind, fields, snapshot, device_id)
        values (p_user, v_tbl, v_id, 'delete-edit', '{}'::jsonb, v_out -> 'preserved', p_device)
        returning id into v_conflict;
      end if;
      update public.sync_entities set data = null, deleted = true, updated_by = p_device
      where user_id = p_user and tbl = v_tbl and id = v_id returning rev into v_rev;
      v_result := jsonb_build_object('opId', p_op ->> 'opId', 'status', case when v_conflict is null then 'applied' else 'conflict' end, 'rev', v_rev);
      if v_conflict is not null then
        v_result := v_result || jsonb_build_object('conflictIds', jsonb_build_array(v_conflict));
      end if;

    when 'edit-deleted' then
      insert into public.sync_conflicts (user_id, tbl, entity_id, kind, fields, snapshot, device_id)
      values (p_user, v_tbl, v_id, 'edit-deleted', '{}'::jsonb, v_out -> 'preserved', p_device)
      returning id into v_conflict;
      update public.sync_entities set updated_at = now()
      where user_id = p_user and tbl = v_tbl and id = v_id returning rev into v_rev;
      v_result := jsonb_build_object('opId', p_op ->> 'opId', 'status', 'conflict', 'rev', v_rev, 'conflictIds', jsonb_build_array(v_conflict));

    else -- noop
      v_result := jsonb_build_object('opId', p_op ->> 'opId', 'status', 'applied');
      if v_cur is not null then
        v_result := v_result || jsonb_build_object('rev', v_row.rev);
      end if;
  end case;

  insert into public.sync_ops (user_id, op_id, device_id, result) values (p_user, p_op ->> 'opId', p_device, v_result);
  return v_result;
end;
$$;

-- Push a batch of operations from a registered device. All-or-nothing per operation.
create function public.sync_push(p_device uuid, p_ops jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  uid uuid := public.sync_require_user();
  v_results jsonb := '[]'::jsonb;
  v_op jsonb;
begin
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 200 then
    raise exception 'invalid-request' using errcode = '22023';
  end if;
  update public.devices set last_sync_at = now(), last_seen_at = now() where id = p_device and user_id = uid;
  if not found then
    -- The device was removed on another device (or never registered): no sync access.
    raise exception 'revoked' using errcode = '42501';
  end if;
  perform public.sync_lock_state(uid);
  for v_op in select value from jsonb_array_elements(p_ops) loop
    begin
      v_results := v_results || jsonb_build_array(public.sync_process_op(uid, p_device::text, v_op));
    exception when others then
      -- Never leak internals; the client keeps the op and shows it in diagnostics.
      v_results := v_results || jsonb_build_array(jsonb_build_object('opId', coalesce(v_op ->> 'opId', ''), 'status', 'rejected', 'reason', 'server-error'));
    end;
  end loop;
  return jsonb_build_object('results', v_results);
end;
$$;

-- Incremental pull: everything of this user after revision `p_since`, in revision order.
create function public.sync_pull(p_since bigint, p_limit int default 500)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  uid uuid := public.sync_require_user();
  v_min bigint;
  v_n int := greatest(1, least(coalesce(p_limit, 500), 500));
  v_changes jsonb;
  v_count int;
  v_cursor bigint;
begin
  select min_cursor into v_min from public.sync_state where user_id = uid;
  if coalesce(p_since, 0) > 0 and p_since < coalesce(v_min, 0) then
    raise exception 'cursor-expired' using errcode = 'P0001';
  end if;
  with page as (
    select tbl, id, data, deleted, rev from public.sync_entities
    where user_id = uid and rev > coalesce(p_since, 0)
    order by rev
    limit v_n + 1
  ), numbered as (
    select page.*, row_number() over (order by rev) as rn from page
  )
  select
    coalesce(jsonb_agg(
      case when deleted or data is null
        then jsonb_build_object('table', tbl, 'id', id, 'rev', rev, 'deleted', true)
        else jsonb_build_object('table', tbl, 'id', id, 'rev', rev, 'deleted', false, 'data', data) end
      order by rev) filter (where rn <= v_n), '[]'::jsonb),
    count(*),
    max(rev) filter (where rn <= v_n)
  into v_changes, v_count, v_cursor
  from numbered;
  return jsonb_build_object('changes', v_changes, 'cursor', coalesce(v_cursor, coalesce(p_since, 0)), 'more', v_count > v_n);
end;
$$;

create function public.sync_status()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'entityCount', (select count(*) from public.sync_entities where user_id = public.sync_require_user() and not deleted),
    'lastRev', coalesce((select last_rev from public.sync_state where user_id = public.sync_require_user()), 0),
    'conflicts', (select count(*) from public.sync_conflicts where user_id = public.sync_require_user() and resolved_at is null)
  )
$$;

create function public.sync_list_conflicts()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'table', c.tbl, 'entityId', c.entity_id, 'kind', c.kind, 'fields', c.fields,
      'deviceId', coalesce(c.device_id, ''), 'deviceName', coalesce(d.name, 'Unbekanntes Gerät'),
      'createdAt', (extract(epoch from c.created_at) * 1000)::bigint
    ) || case when c.snapshot is null then '{}'::jsonb else jsonb_build_object('snapshot', c.snapshot) end
    order by c.created_at), '[]'::jsonb)
  from public.sync_conflicts c
  left join public.devices d on d.id::text = c.device_id and d.user_id = c.user_id
  where c.user_id = public.sync_require_user() and c.resolved_at is null
$$;

-- choice: field conflicts 'server' | 'device'; delete conflicts 'restore' | 'discard'.
create function public.sync_resolve_conflict(p_conflict uuid, p_choice text, p_device uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  uid uuid := public.sync_require_user();
  c public.sync_conflicts%rowtype;
  v_row public.sync_entities%rowtype;
  v_values jsonb;
begin
  perform public.sync_lock_state(uid);
  select * into c from public.sync_conflicts where id = p_conflict and user_id = uid and resolved_at is null for update;
  if not found then return 'not-found'; end if;
  if (c.kind = 'field' and p_choice not in ('server', 'device')) or (c.kind <> 'field' and p_choice not in ('restore', 'discard')) then
    return 'invalid-request';
  end if;
  select * into v_row from public.sync_entities where user_id = uid and tbl = c.tbl and id = c.entity_id for update;
  if p_choice = 'device' and found and not v_row.deleted and v_row.data is not null then
    select coalesce(jsonb_object_agg(key, value -> 'device'), '{}'::jsonb) into v_values from jsonb_each(c.fields);
    update public.sync_entities set data = public.sync_apply_field_values(v_row.data, v_values), deleted = false, updated_by = p_device::text
    where user_id = uid and tbl = c.tbl and id = c.entity_id;
  end if;
  if p_choice = 'restore' and c.snapshot is not null then
    insert into public.sync_entities (user_id, tbl, id, data, deleted, updated_by)
    values (uid, c.tbl, c.entity_id, c.snapshot, false, p_device::text)
    on conflict (user_id, tbl, id) do update set data = excluded.data, deleted = false, updated_by = excluded.updated_by;
  end if;
  update public.sync_conflicts set resolved_at = now(), resolution = p_choice where id = c.id;
  return 'ok';
end;
$$;

-- Removes tombstones older than `p_days` (service role / scheduled job). Devices whose cursor is
-- below a removed revision get 'cursor-expired' on their next pull and resync fully.
create function public.sync_prune_tombstones(p_days int default 180)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total int := 0;
  r record;
begin
  for r in
    select user_id, max(rev) as max_rev, count(*) as n from public.sync_entities
    where deleted and updated_at < now() - make_interval(days => p_days)
    group by user_id
  loop
    update public.sync_state set min_cursor = greatest(min_cursor, r.max_rev) where user_id = r.user_id;
    v_total := v_total + r.n;
  end loop;
  delete from public.sync_entities where deleted and updated_at < now() - make_interval(days => p_days);
  delete from public.sync_ops where received_at < now() - make_interval(days => p_days);
  delete from public.sync_conflicts where resolved_at is not null and resolved_at < now() - make_interval(days => p_days);
  return v_total;
end;
$$;

revoke execute on function public.sync_prune_tombstones(int) from public, anon, authenticated;
grant execute on function public.sync_prune_tombstones(int) to service_role;

revoke execute on function public.sync_push(uuid, jsonb), public.sync_pull(bigint, int), public.sync_status(),
  public.sync_list_conflicts(), public.sync_resolve_conflict(uuid, text, uuid), public.sync_process_op(uuid, text, jsonb)
  from public, anon;
grant execute on function public.sync_push(uuid, jsonb), public.sync_pull(bigint, int), public.sync_status(),
  public.sync_list_conflicts(), public.sync_resolve_conflict(uuid, text, uuid), public.sync_process_op(uuid, text, jsonb)
  to authenticated;
