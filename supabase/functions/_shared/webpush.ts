// Web Push (RFC 8030/8291/8292) with VAPID via the maintained `web-push` package.
// Payloads are end-to-end encrypted for the browser; the push service cannot read them.
import webpush from 'npm:web-push@3.6.7';
import { env } from './http.ts';

export interface Subscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export type SendOutcome = 'ok' | 'gone' | 'failed';

let configured = false;
function configure() {
  if (configured) return;
  webpush.setVapidDetails(env('VAPID_SUBJECT'), env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
  configured = true;
}

export async function sendPush(sub: Subscription, payload: PushPayload, ttlSeconds = 3600): Promise<{ outcome: SendOutcome; status?: number }> {
  configure();
  try {
    const res = await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { TTL: ttlSeconds, urgency: 'high', topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) },
    );
    return { outcome: 'ok', status: res.statusCode };
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    // 404/410: the subscription no longer exists (unsubscribed, browser data cleared, app removed).
    if (status === 404 || status === 410) return { outcome: 'gone', status };
    return { outcome: 'failed', status };
  }
}
