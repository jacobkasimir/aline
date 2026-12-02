/**
 * Best-effort system notifications. A local-only PWA cannot schedule OS
 * notifications while the app is closed; these only fire while the app (or a
 * tab of it) is open. The in-app reminder inbox is the reliable surface.
 */
export type NotificationSupport = 'unsupported' | 'denied' | 'default' | 'granted';

export function notificationSupport(): NotificationSupport {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission as NotificationSupport;
}

/** Must be called from a user gesture. */
export async function requestNotificationPermission(): Promise<NotificationSupport> {
  if (notificationSupport() === 'unsupported') return 'unsupported';
  try {
    const r = await Notification.requestPermission();
    return r as NotificationSupport;
  } catch {
    return notificationSupport();
  }
}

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
