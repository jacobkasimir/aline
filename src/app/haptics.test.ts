import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ on: false }));
const plugin = vi.hoisted(() => ({
  impact: vi.fn(() => Promise.resolve()),
  notification: vi.fn(() => Promise.resolve()),
  selectionStart: vi.fn(() => Promise.resolve()),
  selectionChanged: vi.fn(() => Promise.resolve()),
}));

vi.mock('../platform/platform', () => ({ isNative: () => native.on, platform: () => (native.on ? 'ios' : 'web') }));
vi.mock('@capacitor/haptics', () => ({
  Haptics: plugin,
  ImpactStyle: { Heavy: 'HEAVY', Medium: 'MEDIUM', Light: 'LIGHT' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
}));

import { haptic, hapticImpact, setHapticsEnabled, NATIVE_HAPTICS, VIBRATION_PATTERNS } from './haptics';

function setReducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({ matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }),
  });
}

describe('haptic (web)', () => {
  const orig = Object.getOwnPropertyDescriptor(navigator, 'vibrate');
  beforeEach(() => {
    native.on = false;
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
    expect(plugin.notification).not.toHaveBeenCalled();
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

describe('haptic (native)', () => {
  beforeEach(() => {
    native.on = true;
    setHapticsEnabled(true);
    setReducedMotion(false);
    Object.values(plugin).forEach((f) => f.mockClear());
  });
  afterEach(() => {
    native.on = false;
  });

  it('maps kinds onto the Capacitor Haptics plugin', () => {
    const v = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: v, configurable: true });
    haptic('light');
    expect(plugin.impact).toHaveBeenLastCalledWith({ style: 'LIGHT' });
    haptic('success');
    expect(plugin.notification).toHaveBeenLastCalledWith({ type: 'SUCCESS' });
    haptic('warning');
    expect(plugin.notification).toHaveBeenLastCalledWith({ type: 'WARNING' });
    haptic('error');
    expect(plugin.notification).toHaveBeenLastCalledWith({ type: 'ERROR' });
    haptic('selection');
    haptic('selection');
    expect(plugin.selectionStart.mock.calls.length).toBeLessThanOrEqual(1);
    expect(plugin.selectionChanged).toHaveBeenCalledTimes(2);
    expect(v).not.toHaveBeenCalled();
    delete (navigator as unknown as Record<string, unknown>).vibrate;
  });

  it('maps impact weights', () => {
    hapticImpact('light');
    hapticImpact('medium');
    hapticImpact('heavy');
    expect(plugin.impact.mock.calls.map((c) => (c as unknown as [{ style: string }])[0].style)).toEqual(['LIGHT', 'MEDIUM', 'HEAVY']);
  });

  it('respects the setting and reduced motion', () => {
    setHapticsEnabled(false);
    haptic('success');
    hapticImpact('heavy');
    setHapticsEnabled(true);
    setReducedMotion(true);
    haptic('light');
    haptic('selection');
    expect(plugin.impact).not.toHaveBeenCalled();
    expect(plugin.notification).not.toHaveBeenCalled();
    expect(plugin.selectionChanged).not.toHaveBeenCalled();
  });

  it('never throws or rejects when the plugin fails', async () => {
    plugin.notification.mockImplementationOnce(() => Promise.reject(new Error('no plugin')));
    plugin.impact.mockImplementationOnce(() => { throw new Error('sync'); });
    expect(() => haptic('error')).not.toThrow();
    expect(() => haptic('light')).not.toThrow();
    await Promise.resolve();
  });

  it('has a native mapping for every kind', () => {
    expect(Object.keys(NATIVE_HAPTICS).sort()).toEqual(Object.keys(VIBRATION_PATTERNS).sort());
  });
});
