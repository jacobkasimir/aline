import { defineConfig, devices } from '@playwright/test';

/**
 * Multi-device sync test against the real sync server (which also serves the production build).
 * Each "device" is a separate browser context with its own IndexedDB.
 */
export const SYNC_PORT = 4180;
export const SYNC_DATA_DIR = 'test-results/sync-server-data';

export default defineConfig({
  testDir: 'tests/e2e-sync',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${SYNC_PORT}`, locale: 'de-DE', timezoneId: 'Europe/Berlin', ...devices['Desktop Chrome'] },
  webServer: {
    command: `rm -rf ${SYNC_DATA_DIR} && node server/src/main.ts`,
    env: { ALINE_PORT: String(SYNC_PORT), ALINE_PUBLIC_URL: `http://localhost:${SYNC_PORT}`, ALINE_DATA_DIR: SYNC_DATA_DIR, ALINE_STATIC_DIR: 'dist' },
    url: `http://localhost:${SYNC_PORT}/api/health`,
    reuseExistingServer: false,
    stderr: 'pipe',
  },
});
