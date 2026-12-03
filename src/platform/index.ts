import './native.css';
import { isNative, platform } from './platform';
import { installBackButton } from './backButton';
import { followThemeWithStatusBar } from './statusBar';
import { initNativeReminders } from './nativeReminders';
import { followThemeWithThemeColor } from './themeColor';

export { isNative, platform, type Platform } from './platform';

let initialised = false;

/**
 * Native-shell setup. Safe to call on every platform: on the web it only marks the
 * document; inside the iOS/Android app it wires the back button, status bar, keyboard
 * and OS-scheduled reminder notifications. Never throws.
 */
export async function initPlatform(): Promise<void> {
  if (initialised) return;
  initialised = true;
  const root = document.documentElement;
  root.dataset.platform = platform();
  try {
    followThemeWithThemeColor();
  } catch {
    /* cosmetic */
  }
  if (!isNative()) return;
  root.classList.add('native');

  const steps: Promise<unknown>[] = [];
  const guard = (p: Promise<unknown>) => steps.push(p.catch((e) => console.error('Plattform-Initialisierung', e)));

  if (platform() === 'android') guard(installBackButton());
  guard(Promise.resolve().then(followThemeWithStatusBar));
  guard(initNativeReminders());
  await Promise.all(steps);
}
