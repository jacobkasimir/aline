/**
 * Optional, subtle haptic feedback. Never throws; silently does nothing where unsupported.
 *
 * Browsers expose no real haptics API. What exists:
 * - Android / Chromium: the Vibration API (`navigator.vibrate`) with short patterns.
 * - iOS: Safari and installed PWAs do NOT implement the Vibration API. Since Safari 17.4 / iOS 18 a
 *   non-standard `<input type="checkbox" switch>` produces a system haptic when toggled, and toggling it
 *   through its `<label>` (a programmatic `label.click()`) is the widely used workaround. Caveats:
 *   it is undocumented, only fires reliably inside a user gesture (a long-press timer may not count),
 *   it always produces the same "selection" tick regardless of the requested kind, and community
 *   reports (ios-haptics README) say Apple closed the loophole in iOS 26.5. So treat it as best effort.
 *   The element is invisible, non-focusable, aria-hidden and removed right after the click.
 *   Sources: https://github.com/ionic-team/ionic-framework/issues/29942,
 *            https://unpkg.com/ios-haptics@3.1.1/README.md, https://caniuse.com/mdn-api_navigator_vibrate
 */
export type HapticKind = 'light' | 'success' | 'warning' | 'error' | 'selection';
export type HapticImpact = 'light' | 'medium' | 'heavy';

/** Web fallback durations for impacts (ms). */
const IMPACT_VIBRATION: Record<HapticImpact, number> = { light: 10, medium: 18, heavy: 28 };

export const VIBRATION_PATTERNS: Record<HapticKind, number | number[]> = {
  light: 10,
  selection: 8,
  success: [12, 40, 12],
  warning: [20, 50, 20],
  error: [40, 60, 40, 60, 40],
};

let enabled = true;

/** Mirrors the user setting; called from AppProvider. */
export function setHapticsEnabled(on: boolean): void {
  enabled = on;
}

function reducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function isIosLike(): boolean {
  try {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  } catch {
    return false;
  }
}

function iosSwitchTick(): void {
  if (typeof document === 'undefined' || !document.body) return;
  const label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.tabIndex = -1;
  label.appendChild(input);
  document.body.appendChild(label);
  try {
    label.click();
  } finally {
    label.remove();
  }
}

function webHaptic(pattern: number | number[]): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(pattern);
    return;
  }
  if (isIosLike()) iosSwitchTick();
}

export function haptic(kind: HapticKind = 'light'): void {
  try {
    if (!enabled) return;
    // Plain ticks are the "motion-like" ones; stay quiet for them when reduced motion is requested.
    if ((kind === 'light' || kind === 'selection') && reducedMotion()) return;
    webHaptic(VIBRATION_PATTERNS[kind]);
  } catch {
    /* haptics must never break the UI */
  }
}

/** Physical "thud" of a given weight (e.g. drag-and-drop landing, long-press). Same rules as `haptic`. */
export function hapticImpact(weight: HapticImpact = 'light'): void {
  try {
    if (!enabled) return;
    if (weight === 'light' && reducedMotion()) return;
    webHaptic(IMPACT_VIBRATION[weight]);
  } catch {
    /* haptics must never break the UI */
  }
}
