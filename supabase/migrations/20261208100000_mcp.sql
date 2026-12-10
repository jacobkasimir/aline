-- Claude connector (MCP): a device row per OAuth client, a hard finance lock for OAuth tokens,
-- and one narrow way for Claude to create transactions.
--
-- Tokens issued by Supabase's OAuth 2.1 server carry a `client_id` claim; normal app sessions
-- do not. The lock lives in Postgres (restrictive RLS), so it holds even if the Edge Function
-- or the sync API is buggy.

-- ---------------------------------------------------------------------------
-- Claude device
-- ---------------------------------------------------------------------------

alter table public.devices add column oauth_client_id text;
create unique index devices_oauth_client_idx on public.devices (user_id, oauth_client_id)
  where oauth_client_id is not null;

-- ---------------------------------------------------------------------------
-- Finance lock
-- ---------------------------------------------------------------------------

create function public.mcp_is_oauth() returns boolean
language sql stable
set search_path = ''
as $$
  select (auth.jwt() ->> 'client_id') is not null
$$;

-- Restrictive policies are ANDed with the permissive ones above: an OAuth token never sees or
-- writes finance rows, whatever else the user's policies allow.
create policy "oauth: no finance entities (select)" on public.sync_entities as restrictive for select to authenticated
  using (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));
create policy "oauth: no finance entities (insert)" on public.sync_entities as restrictive for insert to authenticated
  with check (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));
create policy "oauth: no finance entities (update)" on public.sync_entities as restrictive for update to authenticated
  using (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')))
  with check (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));
create policy "oauth: no finance conflicts (select)" on public.sync_conflicts as restrictive for select to authenticated
  using (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));
-- Without these an UPDATE without WHERE could rewrite `tbl` and make a finance conflict readable.
create policy "oauth: no finance conflicts (insert)" on public.sync_conflicts as restrictive for insert to authenticated
  with check (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));
create policy "oauth: no finance conflicts (update)" on public.sync_conflicts as restrictive for update to authenticated
  using (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')))
  with check (not (public.mcp_is_oauth() and tbl in ('transactions', 'recurring', 'planned', 'budgets')));

-- ---------------------------------------------------------------------------
-- Create-only transaction entry for Claude
-- ---------------------------------------------------------------------------

-- Runs as the function owner (bypasses the finance lock) but only ever creates a new
-- `transactions` row for the caller; it can neither read nor change existing finance data.
create function public.mcp_create_transaction(p_device uuid, p_op jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.sync_require_user();
  v_prior jsonb;
  v_result jsonb;
begin
  if not public.mcp_is_oauth() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.devices set last_sync_at = now(), last_seen_at = now() where id = p_device and user_id = uid;
  if not found then
    raise exception 'revoked' using errcode = '42501';
  end if;
  perform public.sync_lock_state(uid);

  select result into v_prior from public.sync_ops where user_id = uid and op_id = p_op ->> 'opId';
  if found then
    return jsonb_strip_nulls(jsonb_build_object(
      'opId', v_prior ->> 'opId', 'status', 'duplicate', 'rev', v_prior -> 'rev', 'reason', v_prior -> 'reason'));
  end if;

  if p_op ->> 'table' is distinct from 'transactions'
     or p_op ->> 'kind' is distinct from 'put'
     or coalesce(p_op -> 'baseRev', 'null'::jsonb) <> 'null'::jsonb then
    return jsonb_build_object('opId', coalesce(p_op ->> 'opId', ''), 'status', 'rejected', 'reason', 'invalid');
  end if;
  if exists (select 1 from public.sync_entities where user_id = uid and tbl = 'transactions' and id = p_op ->> 'id') then
    return jsonb_build_object('opId', coalesce(p_op ->> 'opId', ''), 'status', 'rejected', 'reason', 'exists');
  end if;

  v_result := public.sync_process_op(uid, p_device::text, p_op);
  return jsonb_strip_nulls(jsonb_build_object(
    'opId', v_result ->> 'opId', 'status', v_result ->> 'status', 'rev', v_result -> 'rev', 'reason', v_result -> 'reason'));
end;
$$;

revoke execute on function public.mcp_create_transaction(uuid, jsonb), public.mcp_is_oauth() from public, anon;
grant execute on function public.mcp_create_transaction(uuid, jsonb), public.mcp_is_oauth() to authenticated;
