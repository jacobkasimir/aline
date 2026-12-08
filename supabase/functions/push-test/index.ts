// Sends a test notification to the signed-in user's subscriptions (optionally only one endpoint).
// Uses the caller's JWT, so Row Level Security limits it to their own subscriptions.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { bearer, env, json, preflight } from '../_shared/http.ts';
import { isOAuthClientToken } from '../_shared/oauth.ts';
import { sendPush, type Subscription } from '../_shared/webpush.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== 'POST') return json(req, { error: 'method-not-allowed' }, 405);
  const token = bearer(req);
  if (!token) return json(req, { error: 'unauthenticated' }, 401);

  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: user, error: userError } = await client.auth.getUser(token);
  if (userError || !user.user) return json(req, { error: 'unauthenticated' }, 401);
  if (isOAuthClientToken(token)) return json(req, { error: 'oauth-client-forbidden' }, 403);

  const body = (await req.json().catch(() => ({}))) as { endpoint?: unknown };
  let q = client.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('enabled', true);
  if (typeof body.endpoint === 'string') q = q.eq('endpoint', body.endpoint);
  const { data, error } = await q;
  if (error) return json(req, { error: 'query-failed' }, 500);

  const subs = (data ?? []) as Subscription[];
  const results = await Promise.all(subs.map((s) => sendPush(s, { title: 'Aline', body: 'Test: Push-Benachrichtigungen funktionieren.', url: '/settings/notifications', tag: 'aline-test' }, 120)));
  const gone = subs.filter((_, i) => results[i]!.outcome === 'gone').map((s) => s.id);
  if (gone.length) await client.from('push_subscriptions').delete().in('id', gone);
  return json(req, { subscriptions: subs.length, sent: results.filter((r) => r.outcome === 'ok').length, gone: gone.length });
});
