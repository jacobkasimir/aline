/**
 * Full flow against the real server with two independent browser contexts ("Mac" and "iPhone"):
 * setup with one-time code → upload → pairing with confirmation → download → offline change →
 * sync back → deletion → conflict resolution → revocation.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { SYNC_DATA_DIR, SYNC_PORT } from '../../playwright.sync.config';
import { quickAddTask, skipOnboarding } from '../e2e/helpers';

/** Same as an operator running `npm run server -- setup-code` on the server host. */
function issueSetupCode(): string {
  const r = spawnSync('node', ['server/src/main.ts', 'setup-code'], {
    env: { ...process.env, ALINE_PORT: String(SYNC_PORT), ALINE_PUBLIC_URL: `http://localhost:${SYNC_PORT}`, ALINE_DATA_DIR: SYNC_DATA_DIR },
    encoding: 'utf8',
  });
  const m = r.stderr.match(/([A-Z0-9]{4}(?:-[A-Z0-9]{4}){5})/);
  if (!m) throw new Error(`no setup code in output: ${r.stderr}`);
  return m[1]!;
}

async function device(browser: Browser, mobile = false) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
  return { ctx, page: await ctx.newPage() };
}

async function syncNow(page: Page) {
  await page.goto('/settings/sync');
  await page.getByRole('button', { name: 'Jetzt synchronisieren' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Aktuell|Konflikte vorhanden/ })).toBeVisible({ timeout: 20_000 });
}

test('two devices stay in sync through the real server', async ({ browser }) => {
  // ---- Mac: local data first, then set up the server ----
  const mac = await device(browser);
  await skipOnboarding(mac.page);
  await quickAddTask(mac.page, 'Steuer abgeben morgen');
  await mac.page.goto('/settings/sync');
  await expect(mac.page.getByText('Server einrichten (erstes Gerät)')).toBeVisible();
  await mac.page.getByLabel('Gerätename').fill('Mac');
  await mac.page.getByLabel('Einrichtungscode').fill(issueSetupCode());
  await mac.page.getByRole('button', { name: 'Einrichten' }).click();
  await expect(mac.page.getByText('Der Server ist leer.')).toBeVisible();
  await mac.page.getByRole('button', { name: 'Daten hochladen' }).click();
  await expect(mac.page.getByRole('status').filter({ hasText: 'Aktuell' })).toBeVisible({ timeout: 20_000 });

  // ---- Pair the phone (QR link with the secret in the URL fragment) ----
  await mac.page.getByRole('button', { name: 'Gerät hinzufügen' }).click();
  const dialog = mac.page.getByRole('dialog', { name: 'Gerät hinzufügen' });
  await expect(dialog.getByRole('img', { name: 'QR-Code zum Koppeln' })).toBeVisible();
  const secret = (await dialog.locator('p.mono').textContent())!.trim();

  const phone = await device(browser, true);
  await phone.page.goto(`/settings/sync#pair=${encodeURIComponent(secret)}`);
  await expect(phone.page.getByLabel('Kopplungscode')).toHaveValue(secret);
  expect(new URL(phone.page.url()).hash).toBe(''); // secret removed from the address bar
  await phone.page.getByLabel('Gerätename').fill('iPhone');
  await phone.page.getByRole('button', { name: 'Koppeln' }).click();
  const phoneCode = (await phone.page.getByLabel('Prüfnummer').textContent())!.replace(/\s/g, '');

  await expect(dialog.getByText('iPhone')).toBeVisible({ timeout: 10_000 });
  expect((await dialog.locator('.check-number').textContent())!.replace(/\s/g, '')).toBe(phoneCode);
  await dialog.getByRole('button', { name: 'Ja, Gerät freigeben' }).click();
  await expect(dialog.getByText(/ist gekoppelt/)).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Fertig' }).click();

  // Phone had no own data: download.
  await expect(phone.page.getByRole('button', { name: 'Serverdaten übernehmen' })).toBeVisible({ timeout: 10_000 });
  await phone.page.getByRole('button', { name: 'Serverdaten übernehmen' }).click();
  await expect(phone.page.getByRole('status').filter({ hasText: 'Aktuell' })).toBeVisible({ timeout: 20_000 });

  await phone.page.goto('/tasks?view=upcoming');
  const phoneRow = phone.page.locator('.list-row', { hasText: 'Steuer abgeben' });
  await expect(phoneRow).toContainText('morgen');

  // ---- Phone completes the task offline ----
  await phone.ctx.setOffline(true);
  await phoneRow.getByRole('checkbox').click();
  await expect(phoneRow).toHaveCount(0);
  await phone.page.goto('/settings/sync').catch(() => {});
  await expect(phone.page.getByRole('status').filter({ hasText: /Offline|Änderungen warten|Server nicht erreichbar/ })).toBeVisible({ timeout: 20_000 });
  await phone.ctx.setOffline(false);
  await expect(phone.page.getByRole('status').filter({ hasText: 'Aktuell' })).toBeVisible({ timeout: 30_000 });

  // ---- Mac receives the completion ----
  await syncNow(mac.page);
  await mac.page.goto('/tasks?view=completed');
  await expect(mac.page.locator('.list-row', { hasText: 'Steuer abgeben' })).toBeVisible();

  // ---- Conflict: both rename the same task while the Mac is offline ----
  await mac.ctx.setOffline(true);
  await mac.page.goto('/tasks?view=completed');
  await mac.page.getByRole('button', { name: 'Aktionen für Steuer abgeben' }).click();
  await mac.page.getByRole('menuitem', { name: 'Wieder öffnen' }).click();
  await phone.page.goto('/tasks?view=completed');
  await phone.page.getByRole('button', { name: 'Aktionen für Steuer abgeben' }).click();
  await phone.page.getByRole('menuitem', { name: 'Löschen' }).click();
  await syncNow(phone.page);
  await mac.ctx.setOffline(false);
  await syncNow(mac.page);
  // The Mac edited a task the phone had deleted: kept as a conflict, not silently resurrected or lost.
  await expect(mac.page.getByRole('heading', { name: /Konflikte \(1\)/ })).toBeVisible();
  await expect(mac.page.getByText(/nachdem er auf einem anderen Gerät gelöscht wurde/)).toBeVisible();
  await mac.page.getByRole('button', { name: 'Mit Änderung wiederherstellen' }).click();
  await syncNow(mac.page);
  await syncNow(phone.page);
  await phone.page.goto('/tasks?view=upcoming');
  await expect(phone.page.locator('.list-row', { hasText: 'Steuer abgeben' })).toBeVisible();

  // ---- Revoke the phone ----
  await mac.page.goto('/settings/sync');
  await mac.page.getByRole('button', { name: 'iPhone entfernen' }).click();
  await mac.page.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await phone.page.goto('/settings/sync');
  await phone.page.getByRole('button', { name: 'Jetzt synchronisieren' }).click();
  await expect(phone.page.getByRole('status').filter({ hasText: 'Gerät wurde widerrufen' })).toBeVisible({ timeout: 15_000 });
  // Local data on the revoked phone is untouched.
  await phone.page.goto('/tasks?view=upcoming');
  await expect(phone.page.locator('.list-row', { hasText: 'Steuer abgeben' })).toBeVisible();

  await mac.ctx.close();
  await phone.ctx.close();
});
