import { App } from '@capacitor/app';

function pressEscape(target: EventTarget): void {
  const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
}

/**
 * Android hardware/gesture back:
 *  1. closes the topmost open dialog or menu (they already close on Escape),
 *  2. otherwise goes back in the in-app history,
 *  3. at the start screen (or with no history) leaves the app.
 */
export function handleBack(canGoBack: boolean): 'closed-overlay' | 'back' | 'exit' {
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  if (menu) {
    pressEscape(menu);
    return 'closed-overlay';
  }
  const dialogs = document.querySelectorAll<HTMLElement>('[data-dialog]');
  if (dialogs.length) {
    pressEscape(document.activeElement ?? document);
    return 'closed-overlay';
  }
  const atRoot = window.location.pathname === '/' || window.location.pathname === '';
  if (!atRoot && (canGoBack || window.history.length > 1)) {
    window.history.back();
    return 'back';
  }
  void App.exitApp();
  return 'exit';
}

export async function installBackButton(): Promise<void> {
  await App.addListener('backButton', ({ canGoBack }) => {
    try {
      handleBack(canGoBack);
    } catch (e) {
      console.error(e);
    }
  });
}
