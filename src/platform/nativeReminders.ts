import { App } from '@capacitor/app';
import { LocalNotifications, type ActionPerformed, type LocalNotificationSchema } from '@capacitor/local-notifications';
import { liveQuery } from 'dexie';
import { db } from '../db/db';
import { withDefaults } from '../db/services/settings';
import { dismissReminder, snoozeReminder } from '../db/services/reminders';
import type { Reminder } from '../db/types';
import { platform } from './platform';
import {
  ACTION_DONE,
  ACTION_SNOOZE,
  ACTION_TYPE_ID,
  SNOOZE_MINUTES,
  diffSchedule,
  planNotifications,
  staleDelivered,
  type NotificationExtra,
  type PlannedNotification,
} from './reminderSchedule';

/**
 * OS-scheduled reminder notifications for the native apps. The local database stays the
 * single source of truth: whenever reminders or settings change (from any screen, sync,
 * import …) and whenever the app starts or returns to the foreground, the OS schedule is
 * reconciled against a freshly computed plan. Nothing leaves the device.
 */
const CHANNEL_ID = 'reminders';

export type NativePermission = 'granted' | 'denied' | 'default';
let permission: NativePermission = 'default';

/** Cached so the synchronous `notificationSupport()` can answer. */
export function nativePermission(): NativePermission {
  return permission;
}

function mapPermission(state: string | undefined): NativePermission {
  return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'default';
}

export async function refreshNativePermission(): Promise<NativePermission> {
  try {
    permission = mapPermission((await LocalNotifications.checkPermissions()).display);
  } catch {
    /* keep last known value */
  }
  return permission;
}

/** Must be called from a user gesture (the iOS prompt only appears once). */
export async function requestNativePermission(): Promise<NativePermission> {
  try {
    permission = mapPermission((await LocalNotifications.requestPermissions()).display);
  } catch {
    await refreshNativePermission();
  }
  requestResync();
  return permission;
}

function toSchema(n: PlannedNotification, exact: boolean): LocalNotificationSchema {
  const extra: NotificationExtra = { reminderId: n.reminderId, url: n.url, at: n.at, sig: n.sig };
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    schedule: { at: new Date(n.at), allowWhileIdle: true },
    actionTypeId: ACTION_TYPE_ID,
    extra,
    channelId: CHANNEL_ID,
    threadIdentifier: 'aline-reminders',
    group: 'aline-reminders',
    autoCancel: true,
    // Never let schedule() open the Android "Alarms & reminders" screen on its own;
    // exactness follows what the system currently allows.
    isExactNotification: exact,
  };
}

async function canUseExactAlarms(): Promise<boolean> {
  if (platform() !== 'android') return true;
  try {
    return (await LocalNotifications.checkExactNotificationSetting()).exact_alarm === 'granted';
  } catch {
    return false;
  }
}

async function reconcile(): Promise<void> {
  const perm = await refreshNativePermission();
  const settings = withDefaults(await db.settings.get('app'));
  const pending = (await LocalNotifications.getPending()).notifications;
  if (!settings.notificationsEnabled || perm !== 'granted') {
    if (pending.length) await LocalNotifications.cancel({ notifications: pending.map((p) => ({ id: p.id })) });
    return;
  }
  const active = await db.reminders.where('status').equals('active').toArray();
  const plan = planNotifications(active, Date.now());
  const { cancel, schedule } = diffSchedule(pending, plan);
  if (cancel.length) await LocalNotifications.cancel({ notifications: cancel.map((id) => ({ id })) });
  if (schedule.length) {
    const exact = await canUseExactAlarms();
    await LocalNotifications.schedule({ notifications: schedule.map((n) => toSchema(n, exact)) });
  }
  await clearStaleDelivered(new Map(active.map((r) => [r.id, r])));
}

async function clearStaleDelivered(active: Map<string, Reminder>): Promise<void> {
  try {
    const delivered = (await LocalNotifications.getDeliveredNotifications()).notifications;
    const ids = staleDelivered(delivered, active);
    if (ids.length) await LocalNotifications.removeDeliveredNotificationsById({ ids });
  } catch {
    /* best effort */
  }
}

// Single-flight, debounced reconciliation: bursts of DB writes cause one pass.
let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | null = null;
let again = false;

export function requestResync(delay = 250): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    void runResync();
  }, delay);
}

/** Reconcile immediately (awaitable; used on start-up and in tests). */
export function resyncNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  return runResync();
}

async function runResync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      try {
        await reconcile();
      } catch (e) {
        console.error('Benachrichtigungen konnten nicht geplant werden', e);
      }
    } while (again);
  })();
  try {
    await running;
  } finally {
    running = null;
  }
}

/** In-app navigation without a router reference (BrowserRouter listens to popstate). */
export function navigateInApp(url: string): void {
  if (!url.startsWith('/')) return;
  if (window.location.pathname + window.location.search === url) return;
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx: idx + 1 }, '', url);
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
}

export async function handleNotificationAction(a: Pick<ActionPerformed, 'actionId' | 'notification'>): Promise<void> {
  const extra = (a.notification.extra ?? {}) as Partial<NotificationExtra>;
  const id = extra.reminderId;
  if (!id) return;
  if (a.actionId === ACTION_DONE) await dismissReminder(id);
  else if (a.actionId === ACTION_SNOOZE) await snoozeReminder(id, SNOOZE_MINUTES);
  else navigateInApp(extra.url ?? `/reminders?r=${encodeURIComponent(id)}`);
  if (a.actionId === ACTION_DONE || a.actionId === ACTION_SNOOZE) {
    LocalNotifications.removeDeliveredNotificationsById({ ids: [a.notification.id] }).catch(() => undefined);
  }
}

let started = false;

export async function initNativeReminders(): Promise<void> {
  if (started) return;
  started = true;
  await refreshNativePermission();
  if (platform() === 'android') {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Erinnerungen',
      description: 'Erinnerungen für Aufgaben, Gewohnheiten und Notizen',
      importance: 4,
      visibility: 0,
      vibration: true,
    }).catch(() => undefined);
  }
  await LocalNotifications.registerActionTypes({
    types: [{
      id: ACTION_TYPE_ID,
      actions: [
        // foreground: the app (and its database) must run to record the action reliably.
        { id: ACTION_DONE, title: 'Erledigt', foreground: true },
        { id: ACTION_SNOOZE, title: `In ${SNOOZE_MINUTES} Min.`, foreground: true },
      ],
    }],
  }).catch(() => undefined);
  await LocalNotifications.addListener('localNotificationActionPerformed', (a) => {
    handleNotificationAction(a).catch((e) => console.error(e));
  });
  await App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) requestResync(0);
  });
  // Any change to reminders or settings (UI, sync, import, notification actions) re-plans.
  liveQuery(async () => {
    const [reminders, settings] = await Promise.all([db.reminders.toArray(), db.settings.get('app')]);
    return `${reminders.length}:${reminders.reduce((m, r) => Math.max(m, r.updatedAt), 0)}:${settings?.notificationsEnabled ?? false}`;
  }).subscribe({ next: () => requestResync(), error: (e) => console.error(e) });
}
