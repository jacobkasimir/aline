import { isNative } from '../platform/platform';
import { nativePermission, requestNativePermission } from '../platform/nativeReminders';

/**
 * System notifications.
 *
 * - Native app (iOS/Android): reminders are scheduled with the OS via
 *   @capacitor/local-notifications (src/platform/nativeReminders.ts) and fire even
 *   when the app is closed. The functions below report and request that permission.
 * - Web/PWA: best effort. A local-only PWA cannot schedule OS notifications while the
 *   app is closed; these only fire while the app (or a tab of it) is open.
 * The in-app reminder inbox is the reliable surface everywhere.
 */
export type NotificationSupport = 'unsupported' | 'denied' | 'default' | 'granted';

/** True when reminders are delivered by the OS even while Aline is closed. */
export function scheduledNotificationsAvailable(): boolean {
  return isNative();
}

export function notificationSupport(): NotificationSupport {
  if (isNative()) return nativePermission();
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission as NotificationSupport;
}

/** Must be called from a user gesture. */
export async function requestNotificationPermission(): Promise<NotificationSupport> {
  if (isNative()) return requestNativePermission();
  if (notificationSupport() === 'unsupported') return 'unsupported';
  try {
    const r = await Notification.requestPermission();
    return r as NotificationSupport;
  } catch {
    return notificationSupport();
  }
}

export async function showNotification(title: string, body: string, url: string, tag: string): Promise<boolean> {
  // Native: the OS already delivers the scheduled notification; never show a second one.
  if (isNative()) return false;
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
  if (isNative()) return true;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}
