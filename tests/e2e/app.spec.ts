import { expect, test, type Locator, type Page } from '@playwright/test';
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

/** The note as stored in IndexedDB (what survives a reload), read directly from the database. */
async function storedNote(page: Page, id: string): Promise<{ title: string; body: string } | null> {
  return page.evaluate(async (noteId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('aline');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<{ title: string; body: string } | null>((resolve) => {
        const get = db.transaction('notes').objectStore('notes').get(noteId);
        get.onsuccess = () => resolve(get.result ? { title: get.result.title, body: get.result.body } : null);
        get.onerror = () => resolve(null);
      });
    } finally {
      db.close();
    }
  }, id);
}

const noteId = (page: Page) => new URL(page.url()).pathname.split('/').pop()!;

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
  const body = page.getByRole('textbox', { name: 'Inhalt (Markdown)' });
  await body.click();
  // Enter continues the checklist (like Apple Notes); Enter on the empty item ends it.
  await body.pressSequentially('## Plan\n- [ ] Angebot einholen\n\nSiehe [[Steu');
  // Autocomplete offers the task; Enter inserts the link.
  await expect(page.getByRole('option', { name: /Steuer abgeben/ })).toBeVisible();
  await page.keyboard.press('Enter');
  // Nothing is stored while typing; „Speichern“ stores the Markdown and leaves the note open.
  const id = noteId(page);
  await page.waitForTimeout(700);
  expect(await storedNote(page, id)).toEqual({ title: '', body: '' });
  await expect(page.getByText('Noch nicht gespeichert')).toBeVisible();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert', { exact: true })).toBeVisible();
  expect((await storedNote(page, id))?.body).toBe('## Plan\n- [ ] Angebot einholen\nSiehe [[Steuer abgeben]]');
  // The note shows up in the sidebar explorer.
  await expect(page.getByRole('region', { name: 'Notizen-Explorer' }).getByRole('link', { name: 'Projekt Alpha' })).toBeVisible();
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Projekt Alpha');
  await expect(page.getByLabel('Wert von budget')).toHaveValue('1200 EUR');
  // Live preview: formatting shown, markup hidden; the checkbox toggles the source.
  const editor = page.locator('.md-cm .cm-content');
  await expect(editor.locator('.cm-md-h2')).toHaveText('Plan');
  await expect(editor).not.toContainText('##');
  await expect(editor).not.toContainText('[[');
  await editor.getByRole('checkbox', { name: 'Aufgabe abhaken' }).click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await storedNote(page, id))?.body).toContain('- [x] Angebot einholen');
  await expect(editor.getByRole('checkbox', { name: 'Aufgabe abhaken' })).toBeChecked();
  // The caret's line shows the raw Markdown for editing.
  await editor.getByText('Plan').click();
  await expect(editor.locator('.cm-md-h2')).toHaveText('## Plan');
  // Read mode renders Markdown; the checkbox toggles the source; the link opens the task.
  await page.getByRole('button', { name: 'Lesen' }).click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Aufgabe abhaken' }).click();
  // Following a link closes the note, which saves it.
  await page.locator('.md-view').getByRole('link', { name: 'Steuer abgeben' }).click();
  await expect(page).toHaveURL(/\/tasks\?task=/);
  await expect.poll(async () => (await storedNote(page, id))?.body).toContain('- [ ] Angebot einholen');
  // A rendered link in the live preview opens on click, too.
  await page.goBack();
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.locator('.md-cm .cm-md-wikilink', { hasText: 'Steuer abgeben' }).click();
  await expect(page).toHaveURL(/\/tasks\?task=/);
});

test('notes: concurrent edit in another tab is detected, not overwritten', async ({ page, context }) => {
  // Saving is silent: there must never be a "Leave site?" prompt.
  page.on('dialog', (d) => { throw new Error(`Unexpected dialog: ${d.type()} ${d.message()}`); });
  await page.goto('/notes');
  await page.getByRole('button', { name: 'Notiz', exact: true }).click();
  await page.locator('#note-title').fill('Gemeinsam');
  await page.keyboard.press('ControlOrMeta+s');
  const id = noteId(page);
  await expect.poll(async () => (await storedNote(page, id))?.title).toBe('Gemeinsam');
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator('#note-title')).toHaveValue('Gemeinsam');
  // Both tabs edit; tab 1 saves first, so closing tab 2's note must detect the conflict and stay open.
  await page.locator('#note-title').fill('Version A');
  await other.locator('#note-title').fill('Version B');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await storedNote(page, id))?.title).toBe('Version A');
  await other.getByRole('button', { name: 'Schließen' }).click();
  await expect(other.getByText('an anderer Stelle geändert')).toBeVisible();
  // Nothing was silently overwritten: the stored title is still tab 1's.
  await expect.poll(async () => (await storedNote(page, id))?.title).toBe('Version A');
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Version A');
  // Explicit resolution keeps B and preserves A as a revision.
  await other.getByRole('button', { name: 'Meine Version behalten' }).click();
  await expect(other.getByText('an anderer Stelle geändert')).toHaveCount(0);
  await expect.poll(async () => (await storedNote(page, id))?.title).toBe('Version B');
  await page.reload();
  await expect(page.locator('#note-title')).toHaveValue('Version B');
});

test('notes: typing is flushed when the page is hidden or reloaded, without a prompt', async ({ page }) => {
  page.on('dialog', (d) => { throw new Error(`Unexpected dialog: ${d.type()} ${d.message()}`); });
  await page.goto('/notes');
  await page.getByRole('button', { name: 'Notiz', exact: true }).click();
  await page.locator('#note-title').fill('Schnell');
  const id = noteId(page);
  const body = page.getByRole('textbox', { name: 'Inhalt (Markdown)' });
  await body.click();
  await body.pressSequentially('Erste Zeile');
  // Hiding the app (switching apps on a phone) saves at once, without waiting for the debounce.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => (await storedNote(page, id))?.body, { timeout: 2000 }).toBe('Erste Zeile');
  // ⌘S saves instead of opening the browser's "Save page" dialog.
  await page.reload();
  await body.click();
  await page.keyboard.press('End');
  await body.pressSequentially(' und mehr');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(async () => (await storedNote(page, id))?.body, { timeout: 2000 }).toBe('Erste Zeile und mehr');
});

test('notes: open over the current page, save on close, Escape closes suggestions first @mobile', async ({ page }) => {
  await page.getByRole('button', { name: 'Schnell erfassen' }).first().click();
  await page.getByRole('tab', { name: /Notiz/ }).click();
  await page.locator('#qa-title').fill('Einkauf');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Notiz' });
  await expect(dialog).toBeVisible();
  const id = noteId(page);
  // The page below is still "Heute".
  await expect(page.locator('section[aria-labelledby="w-habits"]')).toBeAttached();
  const body = page.getByRole('textbox', { name: 'Inhalt (Markdown)' });
  await expect(body).toBeFocused();
  await body.pressSequentially('Milch /');
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Notizaktionen' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect((await storedNote(page, id))?.body).toBe('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect((await storedNote(page, id))?.body).toBe('Milch /');
  // Opened by its address, the note lies over the notes list; renaming it updates links when it is saved.
  await page.goto(`/notes/${id}`);
  await page.locator('#note-title').fill('Wocheneinkauf');
  await page.getByRole('button', { name: 'Schließen' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(page.locator('#main').getByRole('link', { name: /Wocheneinkauf/ })).toBeVisible();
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
  await expect(page.getByRole('button', { name: /^Zusammenführen \(\d+ hinzufügen\)$/ })).toBeEnabled();
  await page.getByRole('button', { name: 'Ersetzen …' }).click();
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

// ---------------------------------------------------------------------------------------------
// Touch gestures (src/ui/gestures). Synthetic touch pointer events, so they run in both projects;
// tagged @mobile for the Pixel 7 project. Every gesture also has a button/menu alternative.
// ---------------------------------------------------------------------------------------------

/** Dispatches a touch pointer drag on the element (down → moves → up). */
async function touchDrag(target: Locator, dx: number, dy = 0, opts: { steps?: number; holdMs?: number } = {}) {
  const box = (await target.boundingBox())!;
  await target.evaluate(async (el, { x, y, dx, dy, steps, holdMs }) => {
    const fire = (type: string, cx: number, cy: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: cx, clientY: cy, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
    fire('pointerdown', x, y);
    if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
    for (let i = 1; i <= steps; i++) {
      fire('pointermove', x + (dx * i) / steps, y + (dy * i) / steps);
      await new Promise((r) => setTimeout(r, 16));
    }
    fire('pointerup', x + dx, y + dy);
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2, dx, dy, steps: opts.steps ?? 12, holdMs: opts.holdMs ?? 0 });
}

const swipeFront = (row: Locator) => row.locator('.swipe-front');

test('gestures: swipe right completes a task, undo restores it @mobile', async ({ page }) => {
  await quickAddTask(page, 'Wischen erledigen heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Wischen erledigen' });
  await touchDrag(swipeFront(row), 220);
  await expect(row).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'erledigt' }).getByRole('button', { name: 'Rückgängig' }).click();
  await expect(row).toBeVisible();
});

test('gestures: swipe left reveals Bearbeiten / Auf morgen / Löschen; snooze has undo @mobile', async ({ page }) => {
  await quickAddTask(page, 'Verschiebbar heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Verschiebbar' });
  await touchDrag(swipeFront(row), -160);
  await expect(row).toHaveAttribute('data-open', 'true');
  await expect(row.getByRole('button', { name: 'Bearbeiten' })).toBeVisible();
  await row.getByRole('button', { name: 'Auf morgen' }).click();
  await expect(row).toHaveCount(0);
  await page.goto('/tasks?view=upcoming');
  await expect(page.locator('.list-row', { hasText: 'Verschiebbar' })).toContainText('morgen');
});

test('gestures: full left swipe deletes with undo @mobile', async ({ page }) => {
  await quickAddTask(page, 'Weg damit heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Weg damit' });
  const width = (await row.boundingBox())!.width;
  await touchDrag(swipeFront(row), -(width * 0.9));
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(row).toBeVisible();
});

test('gestures: vertical drag on a task row never opens actions (axis lock) @mobile', async ({ page }) => {
  await quickAddTask(page, 'Nur scrollen heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Nur scrollen' });
  await touchDrag(swipeFront(row), 14, 120);
  await expect(row).not.toHaveAttribute('data-open', 'true');
  await expect(row).not.toHaveAttribute('data-swipe', /.+/);
  await expect(row.getByRole('checkbox')).not.toBeChecked();
});

test('gestures: long press on a task opens the action sheet @mobile', async ({ page }) => {
  await quickAddTask(page, 'Lange drücken heute');
  await page.goto('/tasks?view=today');
  const row = page.locator('.list-row', { hasText: 'Lange drücken' });
  await touchDrag(swipeFront(row), 0, 0, { steps: 1, holdMs: 600 });
  const sheet = page.locator('.dialog.action-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Auf morgen verschieben' }).click();
  await expect(row).toHaveCount(0);
});

test('gestures: task month calendar swipes to the next month, buttons still work @mobile', async ({ page }) => {
  await page.goto('/tasks?layout=calendar');
  const title = page.locator('main h2[aria-live="polite"]');
  const before = await title.textContent();
  await touchDrag(page.locator('.cal'), -200);
  await expect(title).not.toHaveText(before!);
  await page.getByRole('button', { name: 'Vorheriger Monat' }).click();
  await expect(title).toHaveText(before!);
});

test('gestures: habit calendar swipes to the previous week and not into the future @mobile', async ({ page }) => {
  await page.getByRole('button', { name: 'Schnell erfassen' }).first().click();
  await page.getByRole('tab', { name: /Gewohnheit/ }).click();
  await page.locator('#qa-title').fill('Joggen');
  await page.keyboard.press('Enter');
  await page.goto('/habits');
  const card = page.locator('.hcard', { hasText: 'Joggen' });
  const period = card.locator('.hcard-period');
  const thisWeek = await period.textContent();
  await touchDrag(card.locator('.hcal'), -200); // next: blocked, still this week
  await expect(period).toHaveText(thisWeek!);
  await touchDrag(card.locator('.hcal'), 200);
  await expect(period).not.toHaveText(thisWeek!);
  await card.getByRole('button', { name: 'Nächste Woche' }).click();
  await expect(period).toHaveText(thisWeek!);
  // Long press on the header opens the editor.
  await touchDrag(card.locator('.hcard-head'), 0, 0, { steps: 1, holdMs: 600 });
  await expect(page.locator('#h-name')).toHaveValue('Joggen');
});

test('gestures: numeric habit value slider with live value and keyboard steps @mobile', async ({ page }) => {
  await page.goto('/habits');
  await page.getByRole('button', { name: 'Gewohnheit', exact: true }).click();
  await page.locator('#h-name').fill('Wasser');
  await page.getByRole('radio', { name: /Zielwert/ }).check();
  await page.locator('#h-unit').fill('Gläser');
  await page.locator('#h-target').fill('8');
  await page.locator('#h-target').press('Tab');
  await page.getByRole('button', { name: 'Speichern' }).click();
  const card = page.locator('.hcard', { hasText: 'Wasser' });
  await card.locator('.hcell[data-today]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /eintragen/ }).click();
  const slider = page.getByRole('slider', { name: /Schieberegler/ });
  await expect(slider).toHaveAttribute('max', '16');
  // The dialog moves focus to itself one frame after opening; focus the slider only after that.
  await expect(page.locator('.dialog')).toBeFocused();
  await slider.focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', /8 Gläser von 8 Gläser/);
  await expect(page.locator('.dialog input.num').first()).toHaveValue('8');
});

test('gestures: finance overview swipes between months @mobile', async ({ page }) => {
  await page.goto('/finance');
  const title = page.locator('main h2[aria-live="polite"]').first();
  const before = await title.textContent();
  await touchDrag(page.locator('.gx-period').first(), 220);
  await expect(title).not.toHaveText(before!);
  await page.getByRole('button', { name: 'Aktuell' }).click();
  await expect(title).toHaveText(before!);
});

/** Writes a task straight into the local database (quick capture cannot create past due dates). */
async function addTaskDirect(page: Page, title: string, dueDate: string) {
  await page.evaluate(({ title, dueDate }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('aline');
    open.onsuccess = () => {
      const tx = open.result.transaction('tasks', 'readwrite');
      const ts = Date.now();
      tx.objectStore('tasks').put({ id: `e2e-${ts}`, title, description: '', status: 'open', priority: 'medium', dueDate, projectId: null, tags: [], checklist: [], order: ts, createdAt: ts, updatedAt: ts });
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }), { title, dueDate });
}

test('gestures: collapsible overdue group on Today tasks @mobile', async ({ page }) => {
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  await addTaskDirect(page, 'Alt gestern', yesterday);
  await quickAddTask(page, 'Neu heute');
  await page.goto('/tasks?view=today');
  const toggle = page.getByRole('button', { name: /Überfällig/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.list-row', { hasText: 'Alt' })).toBeHidden();
  await page.reload(); // remembered per device
  await expect(page.getByRole('button', { name: /Überfällig/ })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: /Überfällig/ }).press('Enter');
  await expect(page.locator('.list-row', { hasText: 'Alt' })).toBeVisible();
});

/** Writes habit groups and daily check-off habits straight into the local database. */
async function addGroupedHabits(page: Page, groups: { id: string; name: string; parentId: string | null }[], habits: { name: string; groupId: string | null }[]) {
  await page.evaluate(({ groups, habits }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('aline');
    open.onsuccess = () => {
      const tx = open.result.transaction(['habitGroups', 'habits'], 'readwrite');
      const ts = Date.now();
      groups.forEach((g, i) => tx.objectStore('habitGroups').put({ ...g, order: i, collapsed: false, archived: false, createdAt: ts, updatedAt: ts }));
      habits.forEach((h, i) => tx.objectStore('habits').put({ id: `e2e-h${i}`, ...h, description: '', icon: 'circle', startDate: '2026-01-01', trackingType: 'binary', metrics: [], versions: [{ effectiveFrom: '2026-01-01', schedule: { kind: 'daily' }, targets: {}, completionMode: 'all' }], pauses: [], milestones: [], order: i, archived: false, createdAt: ts, updatedAt: ts }));
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }), { groups, habits });
}

test('today habits: top-level groups unfold; the dialog has one tab per group @mobile', async ({ page }) => {
  await addGroupedHabits(page,
    [{ id: 'g1', name: 'Gesundheit', parentId: null }, { id: 'g2', name: 'Sport', parentId: 'g1' }, { id: 'g3', name: 'Lernen', parentId: null }],
    [{ name: 'Wasser trinken', groupId: 'g1' }, { name: 'Joggen', groupId: 'g2' }, { name: 'Vokabeln', groupId: 'g3' }]);
  await page.reload();
  const card = page.locator('section[aria-labelledby="w-habits"]');
  const health = card.getByRole('button', { name: 'Gesundheit' });
  await expect(health).toHaveAttribute('aria-expanded', 'false');
  await expect(card.getByRole('button', { name: 'Sport' })).toHaveCount(0);
  await expect(card.getByText('Joggen')).toBeHidden();
  await health.click();
  await expect(card.getByText('Joggen')).toBeVisible();
  await page.reload(); // remembered per device
  await expect(health).toHaveAttribute('aria-expanded', 'true');

  await card.getByRole('button', { name: 'Alle öffnen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Gewohnheiten' });
  await expect(dialog.getByRole('tab', { name: 'Gesundheit 0/2' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('heading', { name: 'Sport' })).toBeVisible();
  await dialog.getByRole('button', { name: /^Joggen: Geschafft/ }).click();
  await expect(dialog.getByRole('tab', { name: 'Gesundheit 1/2' })).toBeVisible();
  await page.getByRole('tab', { name: /Gesundheit/ }).press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: /Lernen/ })).toBeFocused();
  await expect(dialog.getByText('Vokabeln')).toBeVisible();
  await expect(dialog.getByText('Joggen')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(card.getByText('1/3 geschafft')).toBeVisible();
});

test('gestures: today habits day switcher (buttons and swipe) @mobile', async ({ page }) => {
  const habits = page.locator('section[aria-labelledby="w-habits"]');
  await habits.getByRole('button', { name: 'Vorheriger Tag' }).click();
  await expect(habits.locator('.today-habit-day')).toHaveText('Gestern');
  await habits.getByRole('button', { name: 'Heute', exact: true }).click();
  await expect(habits.locator('.today-habit-day')).toHaveText('Heute');
  await touchDrag(habits.locator('.gx-period'), 200);
  await expect(habits.locator('.today-habit-day')).toHaveText('Gestern');
});
