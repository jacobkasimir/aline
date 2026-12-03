import { afterEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ exitApp: vi.fn(async () => undefined), addListener: vi.fn() }));
vi.mock('@capacitor/app', () => ({ App: app }));
vi.mock('@capacitor/status-bar', () => ({ StatusBar: { setStyle: vi.fn(async () => undefined) }, Style: { Dark: 'DARK', Light: 'LIGHT' } }));

import { handleBack } from './backButton';
import { statusBarStyleFor } from './statusBar';

afterEach(() => {
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
  app.exitApp.mockClear();
});

describe('Android back button', () => {
  it('closes an open dialog via Escape first', () => {
    document.body.innerHTML = '<div data-dialog role="dialog"></div>';
    const onKey = vi.fn();
    document.addEventListener('keydown', onKey);
    expect(handleBack(true)).toBe('closed-overlay');
    expect(onKey.mock.calls[0]![0].key).toBe('Escape');
    document.removeEventListener('keydown', onKey);
  });

  it('goes back in history below the start screen', () => {
    window.history.pushState(null, '', '/tasks');
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    expect(handleBack(true)).toBe('back');
    expect(back).toHaveBeenCalled();
    back.mockRestore();
  });

  it('leaves the app at the start screen', () => {
    expect(handleBack(true)).toBe('exit');
    expect(app.exitApp).toHaveBeenCalled();
  });
});

describe('status bar', () => {
  it('uses light icons on the dark theme and dark icons on the light theme', () => {
    expect(statusBarStyleFor('dark')).toBe('DARK');
    expect(statusBarStyleFor('light')).toBe('LIGHT');
    expect(statusBarStyleFor(undefined)).toBe('LIGHT');
  });
});
