-- Web Push for reminders.
--
-- Reminders are synchronised records (sync_entities, tbl = 'reminders'). Their due instant
-- (`nextAt`, or `snoozedUntil` while snoozed) is computed on the device from the local wall time
-- and IANA zone, so daylight-saving changes are already resolved. A scheduled job calls the
-- push-dispatch Edge Function every minute; it claims due reminders here (idempotent per
-- reminder + due instant), sends Web Push with VAPID and reports the outcome back.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id uuid references public.devices (id) on delete cascade,
  endpoint text not null check (endpoint like 'https://%' and char_length(endpoint) <= 2048),
  p256dh text not null check (char_length(p256dh) between 16 and 256),
  auth text not null check (char_length(auth) between 8 and 64),
  enabled boolean not null default true,
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count int not null default 0,
  unique (user_id, endpoint)
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id) where enabled;

create table public.notification_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  push_enabled boolean not null default true,
  quiet_hours_enabled boolean not null default false,
  quiet_start time not null default '22:00',
  quiet_end time not null default '07:00',
  time_zone text not null default 'UTC' check (char_length(time_zone) between 1 and 64),
  updated_at timestamptz not null default now()
);

-- One row per reminder occurrence that became due: the idempotency key for delivery.
create table public.notification_deliveries (
  user_id uuid not null references auth.users (id) on delete cascade,
  reminder_id text not null,
  due_at bigint not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (user_id, reminder_id, due_at)
);
create index notification_deliveries_retry_idx on public.notification_deliveries (next_attempt_at) where status in ('pending', 'sending', 'failed');

-- Reject unknown time zones early (the dispatcher converts with them).
create function public.notification_settings_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform now() at time zone new.time_zone;
  new.updated_at := now();
  return new;
exception when others then
  raise exception 'invalid time zone' using errcode = '22023';
end;
$$;
create trigger notification_settings_check before insert or update on public.notification_settings
  for each row execute function public.notification_settings_check();

create function public.push_subscriptions_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger push_subscriptions_touch before update on public.push_subscriptions
  for each row execute function public.push_subscriptions_touch();

alter table public.push_subscriptions enable row level security;
alter table public.notification_settings enable row level security;
alter table public.notification_deliveries enable row level security;

create policy "own subscriptions: select" on public.push_subscriptions for select to authenticated using (user_id = (select auth.uid()));
create policy "own subscriptions: insert" on public.push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid())
              and (device_id is null or exists (select 1 from public.devices d where d.id = device_id and d.user_id = (select auth.uid()))));
create policy "own subscriptions: update" on public.push_subscriptions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid())
              and (device_id is null or exists (select 1 from public.devices d where d.id = device_id and d.user_id = (select auth.uid()))));
create policy "own subscriptions: delete" on public.push_subscriptions for delete to authenticated using (user_id = (select auth.uid()));

create policy "own notification settings: select" on public.notification_settings for select to authenticated using (user_id = (select auth.uid()));
create policy "own notification settings: insert" on public.notification_settings for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own notification settings: update" on public.notification_settings for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "own deliveries: select" on public.notification_deliveries for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.push_subscriptions, public.notification_settings, public.notification_deliveries from anon;
revoke insert, update, delete, truncate on public.notification_deliveries from authenticated;

-- ---------------------------------------------------------------------------
-- Dispatcher support (service role only)
-- ---------------------------------------------------------------------------

create function public.push_in_quiet_hours(p_settings public.notification_settings, p_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when p_settings is null or not p_settings.quiet_hours_enabled or p_settings.quiet_start = p_settings.quiet_end then false
    when p_settings.quiet_start < p_settings.quiet_end then
      (p_at at time zone p_settings.time_zone)::time >= p_settings.quiet_start and (p_at at time zone p_settings.time_zone)::time < p_settings.quiet_end
    else
      (p_at at time zone p_settings.time_zone)::time >= p_settings.quiet_start or (p_at at time zone p_settings.time_zone)::time < p_settings.quiet_end
  end
$$;

-- Due instant of a reminder record in epoch ms, or null.
create function public.push_reminder_due(p_data jsonb)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when p_data ->> 'status' is distinct from 'active' then null
    when jsonb_typeof(p_data -> 'snoozedUntil') = 'number' then (p_data ->> 'snoozedUntil')::numeric::bigint
    when jsonb_typeof(p_data -> 'nextAt') = 'number' then (p_data ->> 'nextAt')::numeric::bigint
    else null
  end
$$;

-- Registers newly due reminder occurrences and claims up to `p_limit` deliveries.
-- Returns [{userId, reminderId, dueAt, attempt, title, subscriptions: [{id, endpoint, p256dh, auth}]}].
create function public.push_claim_due(p_limit int default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_claimed jsonb;
begin
  -- 1. New due occurrences (only within 24 h, so a re-enabled account is not flooded with old ones).
  insert into public.notification_deliveries (user_id, reminder_id, due_at)
  select e.user_id, e.id, public.push_reminder_due(e.data)
  from public.sync_entities e
  where e.tbl = 'reminders' and not e.deleted
    and public.push_reminder_due(e.data) <= v_now_ms
    and public.push_reminder_due(e.data) > v_now_ms - 86400000
    and exists (select 1 from public.push_subscriptions s where s.user_id = e.user_id and s.enabled)
  on conflict do nothing;

  -- 2. Occurrences that are no longer current (done, rescheduled, deleted) are skipped.
  update public.notification_deliveries d set status = 'skipped'
  where d.status in ('pending', 'failed', 'sending')
    and not exists (
      select 1 from public.sync_entities e
      where e.user_id = d.user_id and e.tbl = 'reminders' and e.id = d.reminder_id and not e.deleted
        and public.push_reminder_due(e.data) = d.due_at);

  -- 3. Claim what is due now and outside quiet hours / not disabled. Rows stuck in 'sending'
  --    (dispatcher crashed) become claimable again after five minutes; at most three attempts.
  with candidates as (
    select d.user_id, d.reminder_id, d.due_at
    from public.notification_deliveries d
    left join public.notification_settings ns on ns.user_id = d.user_id
    where d.status in ('pending', 'failed', 'sending')
      and d.attempts < 3
      and d.next_attempt_at <= now()
      and coalesce(ns.push_enabled, true)
      and not public.push_in_quiet_hours(ns, now())
    order by d.due_at
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
    for update of d skip locked
  ), claimed as (
    update public.notification_deliveries d
    set status = 'sending', attempts = d.attempts + 1, next_attempt_at = now() + make_interval(mins => 5 * (d.attempts + 1))
    from candidates c
    where d.user_id = c.user_id and d.reminder_id = c.reminder_id and d.due_at = c.due_at
    returning d.user_id, d.reminder_id, d.due_at, d.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'userId', c.user_id, 'reminderId', c.reminder_id, 'dueAt', c.due_at, 'attempt', c.attempts,
      'title', left(coalesce(e.data ->> 'title', 'Erinnerung'), 200),
      'subscriptions', coalesce((
        select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
        from public.push_subscriptions s where s.user_id = c.user_id and s.enabled), '[]'::jsonb)
    )), '[]'::jsonb)
  into v_claimed
  from claimed c
  join public.sync_entities e on e.user_id = c.user_id and e.tbl = 'reminders' and e.id = c.reminder_id;

  return v_claimed;
end;
$$;

-- Outcome of one claimed delivery: [{userId, reminderId, dueAt, sent: bool, error?, okSubscriptions: [id], goneSubscriptions: [id], failedSubscriptions: [id]}].
create function public.push_report(p_results jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
begin
  for r in select value from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    update public.notification_deliveries
    set status = case when (r ->> 'sent')::boolean then 'sent' else 'failed' end,
        sent_at = case when (r ->> 'sent')::boolean then now() else sent_at end,
        last_error = left(r ->> 'error', 200)
    where user_id = (r ->> 'userId')::uuid and reminder_id = r ->> 'reminderId' and due_at = (r ->> 'dueAt')::bigint;

    update public.push_subscriptions set last_success_at = now(), failure_count = 0
    where id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(r -> 'okSubscriptions', '[]'::jsonb)) x);
    update public.push_subscriptions set last_failure_at = now(), failure_count = failure_count + 1,
      enabled = enabled and failure_count + 1 < 20
    where id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(r -> 'failedSubscriptions', '[]'::jsonb)) x);
    -- 404/410 from the push service: the subscription expired or was revoked in the browser.
    delete from public.push_subscriptions
    where id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(r -> 'goneSubscriptions', '[]'::jsonb)) x);
  end loop;
end;
$$;

-- Housekeeping: old delivery records.
create function public.push_cleanup(p_days int default 30)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int;
begin
  delete from public.notification_deliveries where created_at < now() - make_interval(days => p_days);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.push_claim_due(int), public.push_report(jsonb), public.push_cleanup(int) from public, anon, authenticated;
grant execute on function public.push_claim_due(int), public.push_report(jsonb), public.push_cleanup(int) to service_role;
