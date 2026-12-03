const FALLBACK = { light: '#F7F8FA', dark: '#121218' } as const;

/**
 * index.html ships a light/dark `theme-color` pair (media queries) for the first paint.
 * Once the app resolves the theme (which may differ from the system setting), every
 * theme-color meta must carry the same colour, otherwise the browser keeps using the
 * one whose media query matches the OS. Runs on every platform.
 */
export function followThemeWithThemeColor(): () => void {
  const root = document.documentElement;
  const apply = () => {
    const theme = root.dataset.theme === 'dark' ? 'dark' : 'light';
    let color: string = FALLBACK[theme];
    try {
      color = getComputedStyle(root).getPropertyValue('--bg').trim() || color;
    } catch {
      /* keep fallback */
    }
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      if (m.getAttribute('content') !== color) m.setAttribute('content', color);
    });
  };
  apply();
  const obs = new MutationObserver(apply);
  obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  return () => obs.disconnect();
}
