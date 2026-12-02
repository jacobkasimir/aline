import { expect, type Page } from '@playwright/test';

export async function skipOnboarding(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await expect(page.locator('main h1')).toBeVisible();
}

export async function quickAddTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'Schnell erfassen' }).first().click();
  await page.locator('#qa-title').fill(title);
  await page.keyboard.press('Enter');
  await expect(page.locator('.dialog')).toHaveCount(0);
}
