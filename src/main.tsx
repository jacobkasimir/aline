import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles/tokens.css';
import './styles/app.css';
import { App } from './app/App';
import './app/install';
import { db } from './db/db';
import { FatalError } from './app/FatalError';
import { initPlatform } from './platform';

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
  // Native shell setup (permissions cache, back button, status bar, notification schedule).
  // Bounded wait so a slow plugin can never block the first render.
  await Promise.race([initPlatform().catch(() => undefined), new Promise((r) => setTimeout(r, 1500))]);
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
