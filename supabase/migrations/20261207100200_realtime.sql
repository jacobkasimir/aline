-- Realtime "pull now" signal. Only the per-user counter row is published (user_id, last_rev,
-- min_cursor, updated_at) — never note, task or finance content. Realtime applies the RLS select
-- policy of sync_state, so a client only receives its own row.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.sync_state;
  end if;
end;
$$;
