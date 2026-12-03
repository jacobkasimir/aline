import { StatusBar, Style } from '@capacitor/status-bar';

/** Status-bar icon colour for the current theme: dark theme → light icons and vice versa. */
export function statusBarStyleFor(theme: string | undefined): Style {
  return theme === 'dark' ? Style.Dark : Style.Light;
}

/**
 * Keeps the status-bar icons readable. The theme is applied by AppProvider (and the
 * pre-paint script in index.html) via `<html data-theme>`, so watching that attribute
 * follows every change — manual setting, system switch, first paint — without
 * touching the React tree.
 */
export function followThemeWithStatusBar(): () => void {
  const root = document.documentElement;
  let last: Style | null = null;
  const apply = () => {
    const style = statusBarStyleFor(root.dataset.theme);
    if (style === last) return;
    last = style;
    StatusBar.setStyle({ style }).catch(() => undefined);
  };
  apply();
  const obs = new MutationObserver(apply);
  obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  return () => obs.disconnect();
}
