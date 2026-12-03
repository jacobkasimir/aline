import { Capacitor } from '@capacitor/core';

/**
 * Runtime platform detection. The same bundle runs in browsers (PWA) and inside the
 * Capacitor shells; never throws so it is safe to call anywhere, including tests.
 */
export type Platform = 'ios' | 'android' | 'web';

export function platform(): Platform {
  try {
    const p = Capacitor.getPlatform();
    return p === 'ios' || p === 'android' ? p : 'web';
  } catch {
    return 'web';
  }
}

/** True inside the iOS/Android app (not in a browser or installed PWA). */
export function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}
