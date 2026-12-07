import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { haptic, hapticImpact, setHapticsEnabled, VIBRATION_PATTERNS } from './haptics';

function setReducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({ matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }),
  });
}

describe('haptic (web)', () => {
  const orig = Object.getOwnPropertyDescriptor(navigator, 'vibrate');
  beforeEach(() => {
    setHapticsEnabled(true);
    setReducedMotion(false);
  });
  afterEach(() => {
    if (orig) Object.defineProperty(navigator, 'vibrate', orig);
    else delete (navigator as unknown as Record<string, unknown>).vibrate;
    setHapticsEnabled(true);
  });

  it('does not vibrate when disabled', () => {
    const v = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: v, configurable: true });
    setHapticsEnabled(false);
    haptic('success');
    expect(v).not.toHaveBeenCalled();
  });

  it('uses navigator.vibrate with the pattern on Android', () => {
    const v = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'vibrate', { value: v, configurable: true });
    haptic('success');
    expect(v).toHaveBeenCalledWith(VIBRATION_PATTERNS.success);
    haptic('error');
    expect(v).toHaveBeenLastCalledWith(VIBRATION_PATTERNS.error);
  });

  it('stays quiet for light ticks with reduced motion, but not for outcomes', () => {
    const v = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: v, configurable: true });
    setReducedMotion(true);
    haptic('light');
    haptic('selection');
    hapticImpact('light');
    expect(v).not.toHaveBeenCalled();
    haptic('warning');
    expect(v).toHaveBeenCalledWith(VIBRATION_PATTERNS.warning);
  });

  it('does not throw without any API', () => {
    delete (navigator as unknown as Record<string, unknown>).vibrate;
    expect(() => haptic('light')).not.toThrow();
    expect(() => hapticImpact('heavy')).not.toThrow();
  });

  it('swallows errors from vibrate', () => {
    Object.defineProperty(navigator, 'vibrate', { value: () => { throw new Error('x'); }, configurable: true });
    expect(() => haptic('warning')).not.toThrow();
  });
});
