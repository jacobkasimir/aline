// Called every minute by Supabase Cron (see supabase/migrations/*_cron.sql).
// Claims due reminder occurrences (idempotent per reminder + due instant), sends Web Push to every
// enabled subscription of the owner and reports the outcome. Never logs reminder titles.
//
// Auth: `Authorization: Bearer <CRON_SECRET>` — a shared secret, not a user JWT (verify_jwt = false).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { bearer, env, json, safeEqual } from '../_shared/http.ts';
import { sendPush, type Subscription } from '../_shared/webpush.ts';

interface Claimed {
  userId: string;
  reminderId: string;
  dueAt: number;
  attempt: number;
  title: string;
  subscriptions: Subscription[];
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(req, { error: 'method-not-allowed' }, 405);
  const token = bearer(req);
  if (!token || !safeEqual(token, env('CRON_SECRET'))) return json(req, { error: 'unauthenticated' }, 401);

  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.rpc('push_claim_due', { p_limit: 200 });
  if (error) {
    console.error('push_claim_due failed', error.code);
    return json(req, { error: 'claim-failed' }, 500);
  }
  const claimed = (data ?? []) as Claimed[];
  const reports = await Promise.all(
    claimed.map(async (c) => {
      const ok: string[] = [];
      const gone: string[] = [];
      const failed: string[] = [];
      await Promise.all(
        c.subscriptions.map(async (s) => {
          const r = await sendPush(s, { title: c.title, body: 'Erinnerung aus Aline', url: `/reminders?r=${encodeURIComponent(c.reminderId)}`, tag: `reminder:${c.reminderId}` });
          (r.outcome === 'ok' ? ok : r.outcome === 'gone' ? gone : failed).push(s.id);
        }),
      );
      return {
        userId: c.userId,
        reminderId: c.reminderId,
        dueAt: c.dueAt,
        sent: ok.length > 0,
        error: ok.length ? null : c.subscriptions.length ? 'delivery-failed' : 'no-subscription',
        okSubscriptions: ok,
        goneSubscriptions: gone,
        failedSubscriptions: failed,
      };
    }),
  );
  if (reports.length) {
    const { error: reportError } = await admin.rpc('push_report', { p_results: reports });
    if (reportError) console.error('push_report failed', reportError.code);
  }
  const sent = reports.filter((r) => r.sent).length;
  console.log(`push-dispatch claimed=${claimed.length} sent=${sent}`);
  return json(req, { claimed: claimed.length, sent });
});
