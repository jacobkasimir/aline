import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { haptic, setHapticsEnabled, VIBRATION_PATTERNS } from './haptics';

describe('haptic', () => {
  const orig = Object.getOwnPropertyDescriptor(navigator, 'vibrate');
  beforeEach(() => setHapticsEnabled(true));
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

  it('does not throw without any API', () => {
    delete (navigator as unknown as Record<string, unknown>).vibrate;
    expect(() => haptic('light')).not.toThrow();
  });

  it('swallows errors from vibrate', () => {
    Object.defineProperty(navigator, 'vibrate', { value: () => { throw new Error('x'); }, configurable: true });
    expect(() => haptic('warning')).not.toThrow();
  });
});
