// Deletes the signed-in user's account. Every table references auth.users with ON DELETE CASCADE,
// so synced records, devices, conflicts, push subscriptions and settings are removed with it.
// The app offers an export first; local data on the device is left alone.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { bearer, env, json, preflight } from '../_shared/http.ts';
import { isOAuthClientToken } from '../_shared/oauth.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== 'POST') return json(req, { error: 'method-not-allowed' }, 405);
  const token = bearer(req);
  if (!token) return json(req, { error: 'unauthenticated' }, 401);

  const body = (await req.json().catch(() => ({}))) as { confirm?: unknown };
  if (body.confirm !== 'KONTO LÖSCHEN') return json(req, { error: 'confirmation-required' }, 400);

  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return json(req, { error: 'unauthenticated' }, 401);
  // Connected apps (OAuth tokens, e.g. Claude) must never delete the account.
  if (isOAuthClientToken(token)) return json(req, { error: 'oauth-client-forbidden' }, 403);

  const { error: delError } = await admin.auth.admin.deleteUser(data.user.id);
  if (delError) {
    console.error('deleteUser failed', delError.status);
    return json(req, { error: 'delete-failed' }, 500);
  }
  return json(req, { deleted: true });
});
