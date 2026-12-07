import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles/tokens.css';
import './styles/app.css';
import { App } from './app/App';
import './app/install';
import { db } from './db/db';
import { FatalError } from './app/FatalError';
import './styles/app-shell.css';
import { followThemeWithThemeColor } from './app/themeColor';

const root = createRoot(document.getElementById('root')!);

async function boot() {
  if (typeof indexedDB === 'undefined') {
    root.render(<FatalError kind="no-indexeddb" />);
    return;
  }
  try {
    await db.open();
  } catch (e) {
    const name = (e as { name?: string })?.name ?? '';
    root.render(<FatalError kind={name === 'VersionError' ? 'version' : name === 'UpgradeError' ? 'migration' : 'open'} detail={String((e as Error)?.message ?? e)} />);
    return;
  }
  try {
    followThemeWithThemeColor();
  } catch {
    /* cosmetic */
  }
  db.on('versionchange', () => {
    // Another tab opened a newer schema: close so its upgrade can proceed, then reload.
    db.close();
    window.location.reload();
  });
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
