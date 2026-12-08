-- Claude connector (MCP), part 2: an OAuth token only sees and changes its own device row.
--
-- Without this, a token issued to Claude could list the user's other devices, rename or delete
-- them (which revokes their sync), or push through the app's device id. App sessions (no
-- `client_id` claim) are unaffected.

create function public.mcp_client_id() returns text
language sql stable
set search_path = ''
as $$
  select auth.jwt() ->> 'client_id'
$$;

revoke execute on function public.mcp_client_id() from public, anon;
grant execute on function public.mcp_client_id() to authenticated;

-- Restrictive: ANDed with the "own devices" policies.
create policy "oauth: own device only (select)" on public.devices as restrictive for select to authenticated
  using ((select public.mcp_client_id()) is null or oauth_client_id = (select public.mcp_client_id()));
create policy "oauth: own device only (insert)" on public.devices as restrictive for insert to authenticated
  with check ((select public.mcp_client_id()) is null or oauth_client_id = (select public.mcp_client_id()));
create policy "oauth: own device only (update)" on public.devices as restrictive for update to authenticated
  using ((select public.mcp_client_id()) is null or oauth_client_id = (select public.mcp_client_id()))
  with check ((select public.mcp_client_id()) is null or oauth_client_id = (select public.mcp_client_id()));
create policy "oauth: own device only (delete)" on public.devices as restrictive for delete to authenticated
  using ((select public.mcp_client_id()) is null or oauth_client_id = (select public.mcp_client_id()));

-- mcp_create_transaction: the device must belong to the calling OAuth client.
create or replace function public.mcp_create_transaction(p_device uuid, p_op jsonb)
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
  -- Definer bypasses RLS on devices, so tie the device to the calling client explicitly.
  update public.devices set last_sync_at = now(), last_seen_at = now()
  where id = p_device and user_id = uid and oauth_client_id = (auth.jwt() ->> 'client_id');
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
