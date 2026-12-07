-- Scheduled jobs (Supabase Cron = pg_cron, HTTP via pg_net).
--
-- The dispatcher URL and its shared secret are read from Supabase Vault at run time, so no
-- secret is stored in this migration. Until both secrets exist the job does nothing:
--
--   select vault.create_secret('https://<project-ref>.supabase.co', 'aline_project_url');
--   select vault.create_secret('<same value as the CRON_SECRET function secret>', 'aline_cron_secret');
--
-- See DEPLOYMENT.md, step 9.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'aline-push-dispatch',
  '* * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'aline_project_url') || '/functions/v1/push-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'aline_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  )
  where exists (select 1 from vault.decrypted_secrets where name = 'aline_project_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'aline_cron_secret');
  $job$
);

-- Weekly: remove tombstones older than 180 days and old idempotency / delivery records.
select cron.schedule('aline-prune', '17 3 * * 0', $job$ select public.sync_prune_tombstones(180); select public.push_cleanup(30); $job$);
