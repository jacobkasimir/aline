import { defineConfig, devices } from '@playwright/test';

// Runs against the production build (service worker enabled). Build first: `npm run build`.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  // Full Chromium instead of the separate headless shell: only `npx playwright install chromium` is needed.
  use: { channel: 'chromium', baseURL: 'http://localhost:4174', locale: 'de-DE', timezoneId: 'Europe/Berlin' },
  webServer: { command: 'npx vite preview --port 4174 --strictPort', port: 4174, reuseExistingServer: false },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome']} },
    { name: 'mobile', use: { ...devices['Pixel 7']}, grep: /@mobile/ },
  ],
});
