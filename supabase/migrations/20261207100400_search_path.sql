-- Security advisor (0011): pin search_path on the pure JSON helpers too. They only reference
-- schema-qualified objects, so behaviour is unchanged.
alter function public.sync_unset() set search_path = '';
alter function public.sync_norm(jsonb) set search_path = '';
alter function public.sync_same(jsonb, jsonb) set search_path = '';
alter function public.sync_wire(jsonb) set search_path = '';
alter function public.sync_write(jsonb, text, jsonb) set search_path = '';
alter function public.sync_max(jsonb, jsonb) set search_path = '';
