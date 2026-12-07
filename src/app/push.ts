/**
 * Web Push subscription management (signed-in users).
 *
 * - The permission prompt is only ever shown after an explicit tap (Safari requires it).
 * - iOS/iPadOS: Web Push works only in the installed home-screen app (iOS 16.4+), never in a
 *   Safari tab. `pushCapability()` tells the UI which case applies.
 * - Each device stores its own subscription (endpoint + keys) linked to the account and device.
 *   Account-wide preferences (on/off, quiet hours, time zone) live in `notification_settings`.
 */
import { cloudEnv, getClient } from '../cloud/client';
import { getConfig } from '../sync/state';
import { deviceTimeZone } from '../domain/dates';
import { isIos, isStandalone, notificationSupport, requestNotificationPermission, setPushActiveFlag } from './notifications';

export type PushCapability =
  | 'ok'
  /** No VAPID key in this build or no cloud configured. */
  | 'not-configured'
  /** Browser without Push API / service worker. */
  | 'unsupported'
  /** iPhone/iPad in Safari: install to the home screen first. */
  | 'ios-needs-install'
  | 'denied';

export function pushCapability(): PushCapability {
  const env = cloudEnv();
  if (!env?.vapidPublicKey) return 'not-configured';
  const hasApis = typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window;
  if (!hasApis) return isIos() && !isStandalone() ? 'ios-needs-install' : 'unsupported';
  if (notificationSupport() === 'denied') return 'denied';
  return 'ok';
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg) return reg;
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushCapability() === 'not-configured' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return (await reg?.pushManager.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

/** Must be called from a tap. Asks for permission, subscribes and stores the subscription for this device. */
export async function enablePushOnThisDevice(): Promise<'ok' | 'denied' | 'unsupported' | 'error'> {
  const env = cloudEnv();
  if (!env?.vapidPublicKey) return 'unsupported';
  const perm = await requestNotificationPermission();
  if (perm === 'denied' || perm === 'default') return 'denied';
  if (perm !== 'granted') return 'unsupported';
  try {
    const reg = await registration();
    const key = urlBase64ToUint8Array(env.vapidPublicKey);
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with another server key cannot receive our pushes: replace it.
    const existingKey = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (sub && existingKey && (existingKey.length !== key.length || existingKey.some((b, i) => b !== key[i]))) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await saveSubscription(sub);
    await saveTimeZone();
    setPushActiveFlag(true);
    return 'ok';
  } catch {
    return 'error';
  }
}

async function saveSubscription(sub: PushSubscription): Promise<void> {
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('incomplete subscription');
  const cfg = await getConfig();
  const c = await getClient();
  const { error } = await c.from('push_subscriptions').upsert(
    { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, device_id: cfg.deviceId, enabled: true, user_agent: navigator.userAgent.slice(0, 300) },
    { onConflict: 'user_id,endpoint' },
  );
  if (error) throw error;
}

/** Keeps the server's idea of the user's time zone (quiet hours) in step with this device. */
export async function saveTimeZone(): Promise<void> {
  const c = await getClient();
  await c.from('notification_settings').upsert({ time_zone: deviceTimeZone() }, { onConflict: 'user_id' });
}

/** Stops push on this device (browser subscription and server record). */
export async function disablePushOnThisDevice(opts: { serverAlreadyGone?: boolean } = {}): Promise<void> {
  const sub = await currentSubscription();
  setPushActiveFlag(false);
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => false);
  if (opts.serverAlreadyGone) return;
  const c = await getClient();
  await c.from('push_subscriptions').delete().eq('endpoint', endpoint);
}

/** Re-saves the subscription if the browser rotated it (e.g. after an update). Called on start. */
export async function refreshPushSubscription(): Promise<void> {
  if (pushCapability() !== 'ok' || notificationSupport() !== 'granted') return;
  const sub = await currentSubscription();
  if (!sub) {
    setPushActiveFlag(false);
    return;
  }
  await saveSubscription(sub);
  await saveTimeZone();
  setPushActiveFlag(true);
}

export interface NotificationPrefs {
  push_enabled: boolean;
  quiet_hours_enabled: boolean;
  quiet_start: string;
  quiet_end: string;
  time_zone: string;
}

export const DEFAULT_PREFS: NotificationPrefs = { push_enabled: true, quiet_hours_enabled: false, quiet_start: '22:00', quiet_end: '07:00', time_zone: 'UTC' };

export async function loadPrefs(): Promise<NotificationPrefs> {
  const c = await getClient();
  const { data, error } = await c.from('notification_settings').select('push_enabled, quiet_hours_enabled, quiet_start, quiet_end, time_zone').maybeSingle();
  if (error) throw error;
  const p = (data as NotificationPrefs | null) ?? { ...DEFAULT_PREFS, time_zone: deviceTimeZone() };
  return { ...p, quiet_start: p.quiet_start.slice(0, 5), quiet_end: p.quiet_end.slice(0, 5) };
}

export async function savePrefs(patch: Partial<NotificationPrefs>): Promise<void> {
  const c = await getClient();
  const { error } = await c.from('notification_settings').upsert({ ...patch, time_zone: patch.time_zone ?? deviceTimeZone() }, { onConflict: 'user_id' });
  if (error) throw error;
}

export interface DeviceSubscription {
  id: string;
  device_id: string | null;
  enabled: boolean;
  created_at: string;
  last_success_at: string | null;
  endpoint: string;
}

export async function listSubscriptions(): Promise<DeviceSubscription[]> {
  const c = await getClient();
  const { data, error } = await c.from('push_subscriptions').select('id, device_id, enabled, created_at, last_success_at, endpoint').order('created_at');
  if (error) throw error;
  return data as DeviceSubscription[];
}

export async function setSubscriptionEnabled(id: string, enabled: boolean): Promise<void> {
  const c = await getClient();
  const { error } = await c.from('push_subscriptions').update({ enabled }).eq('id', id);
  if (error) throw error;
}

export async function removeSubscription(id: string): Promise<void> {
  const c = await getClient();
  const { error } = await c.from('push_subscriptions').delete().eq('id', id);
  if (error) throw error;
}

export async function sendTestPush(endpoint?: string): Promise<{ sent: number; subscriptions: number }> {
  const c = await getClient();
  const { data, error } = await c.functions.invoke('push-test', { body: endpoint ? { endpoint } : {} });
  if (error) throw error;
  return data as { sent: number; subscriptions: number };
}
