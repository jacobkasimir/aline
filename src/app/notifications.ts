/**
 * System notifications (browser / installed PWA).
 *
 * - While Aline is open: best-effort local notifications for due reminders (src/app/background.ts).
 * - With an account: real Web Push from the server, also while Aline is closed, where the platform
 *   supports it (src/app/push.ts). On iOS/iPadOS this requires the home-screen web app (iOS 16.4+).
 * The in-app reminder inbox is the reliable surface everywhere.
 */
export type NotificationSupport = 'unsupported' | 'denied' | 'default' | 'granted';

export function notificationSupport(): NotificationSupport {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission as NotificationSupport;
}

/** Must be called from a user gesture (Safari rejects it otherwise). */
export async function requestNotificationPermission(): Promise<NotificationSupport> {
  if (notificationSupport() === 'unsupported') return 'unsupported';
  try {
    const r = await Notification.requestPermission();
    return r as NotificationSupport;
  } catch {
    return notificationSupport();
  }
}

/** Notification tag shared by local and push notifications, so one reminder never shows twice. */
export const reminderTag = (reminderId: string) => `reminder:${reminderId}`;

export async function showNotification(title: string, body: string, url: string, tag: string): Promise<boolean> {
  if (notificationSupport() !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg?.showNotification) {
      await reg.showNotification(title, { body, tag, data: { url }, icon: '/icons/aline-v3-192.png', badge: '/icons/aline-v3-badge-96.png' });
      return true;
    }
    const n = new Notification(title, { body, tag, icon: '/icons/aline-v3-192.png' });
    n.onclick = () => {
      window.focus();
      window.location.assign(url);
    };
    return true;
  } catch {
    return false;
  }
}

export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Mac') && 'ontouchend' in document);
}

export function isStandalone(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

const PUSH_FLAG = 'aline.pushActive';

/** True when this device has an active Web Push subscription (reminders arrive even while Aline is closed). */
export function scheduledNotificationsAvailable(): boolean {
  try {
    return localStorage.getItem(PUSH_FLAG) === '1' && notificationSupport() === 'granted';
  } catch {
    return false;
  }
}

export function setPushActiveFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(PUSH_FLAG, '1');
    else localStorage.removeItem(PUSH_FLAG);
  } catch {
    /* private mode */
  }
}
