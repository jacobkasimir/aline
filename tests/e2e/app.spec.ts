import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { quickAddTask, skipOnboarding } from './helpers';

test.beforeEach(async ({ page }) => {
  await skipOnboarding(page);
});

test('task: create, persist across reload, complete, reopen', async ({ page }) => {
  await quickAddTask(page, 'Steuer abgeben morgen');
  await page.goto('/tasks?view=upcoming');
  const row = page.locator('.list-row', { hasText: 'Steuer abgeben' });
  await expect(row).toContainText('morgen');
  await page.reload();
  await expect(row).toBeVisible();
  // Completing moves the row out of this view, so click and assert it leaves
  // (check()/uncheck() would wait for a checked state on a detached element).
  await row.getByRole('checkbox').click();
  await expect(row).toHaveCount(0);
  await page.goto('/tasks?view=completed');
  const doneRow = page.locator('.list-row', { hasText: 'Steuer abgeben' });
  await expect(doneRow.getByRole('checkbox')).toBeChecked();
  await doneRow.getByRole('checkbox').click();
  await expect(doneRow).toHaveCount(0);
  await page.goto('/tasks?view=upcoming');
  await expect(page.locator('.list-row', { hasText: 'Steuer abgeben' })).toBeVisible();
});

test('task: date-only task due today is not overdue', async ({ page }) => {
  await quickAddTask(page, 'Heute erledigen heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Heute erledigen' });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText('überfällig');
});

test('habit: quick-add, complete on Today, persists', async ({ page }) => {
  await page.getByRole('button', { name: 'Schnell erfassen' }).first().click();
  await page.getByRole('tab', { name: /Gewohnheit/ }).click();
  await page.locator('#qa-title').fill('Meditieren');
  await page.keyboard.press('Enter');
  await page.goto('/');
  const row = page.locator('.habit-row', { hasText: 'Meditieren' });
  // One tap per status: Geschafft / In Arbeit / Nicht geschafft.
  await row.getByRole('button', { name: /^Meditieren: In Arbeit/ }).click();
  await expect(row.getByRole('button', { name: /^Meditieren: In Arbeit/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toContainText('In Arbeit');
  await row.getByRole('button', { name: /^Meditieren: Geschafft/ }).click();
  await expect(row.getByRole('button', { name: /^Meditieren: Geschafft/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(row.getByRole('button', { name: /^Meditieren: In Arbeit/ })).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(row).toContainText('Geschafft');
  // Tapping the active status again resets it.
  await row.getByRole('button', { name: /^Meditieren: Geschafft/ }).click();
  await expect(row).toContainText('Offen');
  await row.getByRole('button', { name: /^Meditieren: Nicht geschafft/ }).click();
  await expect(row).toContainText('Nicht geschafft');
});

test('habits page: Habo-style calendar — tap checks, long press/right-click opens the menu, comments', async ({ page }) => {
  await page.getByRole('button', { name: 'Schnell erfassen' }).first().click();
  await page.getByRole('tab', { name: /Gewohnheit/ }).click();
  await page.locator('#qa-title').fill('Lesen');
  await page.keyboard.press('Enter');
  await page.goto('/habits');
  const card = page.locator('.hcard', { hasText: 'Lesen' });
  const todayCell = card.locator('.hcell[data-today]');
  await expect(todayCell).toHaveAttribute('data-kind', 'empty');
  await todayCell.click();
  await expect(todayCell).toHaveAttribute('data-kind', 'done');
  await todayCell.click(); // tap again clears
  await expect(todayCell).toHaveAttribute('data-kind', 'empty');
  await todayCell.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Nicht geschafft' }).click();
  await expect(todayCell).toHaveAttribute('data-kind', 'failed');
  await todayCell.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'In Arbeit' }).click();
  await expect(todayCell).toHaveAttribute('data-kind', 'inProgress');
  // Long press (touch-style) opens the same menu.
  const box = (await todayCell.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  await page.getByRole('menuitem', { name: 'Kommentar …' }).click();
  await page.getByLabel('Kommentar zu Lesen').fill('20 Seiten');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(todayCell).toHaveAttribute('aria-label', /mit Kommentar/);
  await expect(todayCell.locator('.hcell-note')).toBeVisible();
  // Month view and back.
  await card.getByRole('button', { name: 'Monatsansicht' }).click();
  await expect(card.locator('.hcal-month')).toBeVisible();
  await page.reload();
  await expect(card.locator('.hcal-month')).toBeVisible(); // remembered per device
  await expect(card.locator('.hcell[data-today]')).toHaveAttribute('data-kind', 'inProgress');
});

test('notes: Markdown with properties and [[links]] to notes and tasks, sidebar explorer', async ({ page }) => {
  await quickAddTask(page, 'Steuer abgeben');
  await page.goto('/notes');
  await page.getByRole('button', { name: 'Notiz', exact: true }).click();
  await page.locator('#note-title').fill('Projekt Alpha');
  await page.getByRole('button', { name: '+ Eigenschaften' }).click();
  await page.getByRole('button', { name: 'Eigenschaft hinzufügen' }).click();
  await page.getByLabel('Name der Eigenschaft').fill('budget');
  await page.getByLabel('Name der Eigenschaft').blur();
  await page.getByLabel('Wert von budget').fill('1200 EUR');
  const body = page.locator('#note-body');
  await body.click();
  await body.pressSequentially('## Plan\n- [ ] Angebot einholen\nSiehe [[Steu');
  // Autocomplete offers the task; Enter inserts the link.
  await expect(page.getByRole('option', { name: /Steuer abgeben/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(body).toHaveValue('## Plan\n- [ ] Angebot einholen\nSiehe [[Steuer abgeben]]');
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible({ timeout: 5000 });
  // The note shows up in the sidebar explorer.
  await expect(page.getByRole('region', { name: 'Notizen-Explorer' }).getByRole('link', { name: 'Projekt Alpha' })).toBeVisible();
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Projekt Alpha');
  await expect(page.getByLabel('Wert von budget')).toHaveValue('1200 EUR');
  // Read mode renders Markdown; the checkbox toggles the source; the link opens the task.
  await page.getByRole('button', { name: 'Lesen' }).click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Aufgabe abhaken' }).click();
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await expect(page.locator('#note-body')).toHaveValue(/- \[x\] Angebot einholen/);
  await page.getByRole('button', { name: 'Lesen' }).click();
  await page.locator('.md-view').getByRole('link', { name: 'Steuer abgeben' }).click();
  await expect(page).toHaveURL(/\/tasks\?task=/);
});

test('notes: concurrent edit in another tab is detected, not overwritten', async ({ page, context }) => {
  await page.goto('/notes');
  await page.getByRole('button', { name: 'Notiz', exact: true }).click();
  await page.locator('#note-title').fill('Gemeinsam');
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator('#note-title')).toHaveValue('Gemeinsam');
  // Both tabs edit before either autosave fires (700 ms debounce): tab 1 saves first, tab 2 must detect the conflict.
  await page.locator('#note-title').fill('Version A');
  await other.locator('#note-title').fill('Version B');
  await expect(other.getByText('an anderer Stelle geändert')).toBeVisible();
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible();
  // Nothing was silently overwritten: the stored title is still tab 1's.
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Version A');
  // Explicit resolution keeps B and preserves A as a revision.
  await other.getByRole('button', { name: 'Meine Version behalten' }).click();
  await expect(other.getByText('Gespeichert', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Version B');
});

test('finance: exact decimal entry and totals', async ({ page }) => {
  await page.goto('/finance');
  for (const amt of ['0,10', '0,20']) {
    await page.getByRole('button', { name: 'Ausgabe' }).first().click();
    await page.locator('#tx-amount').fill(amt);
    await page.locator('#tx-title').fill('Kaugummi');
    await page.keyboard.press('Enter');
    await expect(page.locator('.dialog')).toHaveCount(0);
  }
  await expect(page.locator('.metric', { hasText: 'Ausgaben (erfasst)' })).toContainText('0,30');
});

test('backup: export then restore after reset (full round trip)', async ({ page }) => {
  await quickAddTask(page, 'Gesichert');
  await page.goto('/settings/backup');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Alles exportieren (.zip)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^aline-export-.*\.zip$/);
  const zipBytes = readFileSync((await download.path())!);
  const entries = unzipSync(new Uint8Array(zipBytes));
  expect(JSON.parse(strFromU8(entries['.aline/aline-backup.json']!)).format).toBe('aline-backup');
  expect(strFromU8(entries['Aufgaben/Gesichert.md']!)).toContain('status: offen');
  // Reset everything
  await page.getByRole('button', { name: 'Alle Daten löschen …' }).click();
  await page.locator('#confirm-text').fill('LÖSCHEN');
  await page.getByRole('button', { name: 'Alles löschen' }).click();
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await page.goto('/tasks?view=inbox');
  await expect(page.locator('.list-row', { hasText: 'Gesichert' })).toHaveCount(0);
  // Invalid file first: nothing changes
  await page.goto('/settings/backup');
  await page.locator('#b-file').setInputFiles({ name: 'kaputt.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') });
  await expect(page.getByText('kann nicht importiert werden')).toBeVisible();
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  // Valid restore from the ZIP
  await page.locator('#b-file').setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/zip', buffer: zipBytes });
  await expect(page.getByText('Die Sicherung ist gültig.')).toBeVisible();
  await page.getByRole('button', { name: 'Daten ersetzen …' }).click();
  await page.locator('#confirm-text').fill('ERSETZEN');
  await page.getByRole('button', { name: 'Ersetzen', exact: true }).click();
  await expect(page.getByText('wiederhergestellt und überprüft')).toBeVisible();
  await page.goto('/tasks?view=inbox');
  await expect(page.locator('.list-row', { hasText: 'Gesichert' })).toBeVisible();
});

test('command palette: keyboard search and navigation', async ({ page }) => {
  await quickAddTask(page, 'Zahnarzt anrufen');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('zahnarzt');
  await expect(page.getByRole('option', { name: /Zahnarzt anrufen/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/tasks\?task=/);
  await expect(page.getByRole('dialog', { name: 'Aufgabe bearbeiten' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('dialogs trap focus and restore it', async ({ page }) => {
  await page.goto('/tasks');
  const opener = page.getByRole('button', { name: 'Aufgabe', exact: true });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#task-title')).toBeFocused();
  for (let i = 0; i < 40; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});

test('offline: app shell and data load without network after caching', async ({ page, context }) => {
  await quickAddTask(page, 'Offline sichtbar');
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready).active);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.goto('/tasks?view=inbox');
  await expect(page.locator('.list-row', { hasText: 'Offline sichtbar' })).toBeVisible();
  await page.goto('/notes');
  await expect(page.locator('main h1')).toHaveText('Notizen');
  await context.setOffline(false);
});

test('main navigation: every destination renders @mobile', async ({ page }) => {
  for (const path of ['/', '/tasks', '/habits', '/notes', '/finance', '/finance/recurring', '/insights', '/reminders', '/settings', '/settings/backup', '/more']) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.locator('.fatal')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(0);
  }
});
