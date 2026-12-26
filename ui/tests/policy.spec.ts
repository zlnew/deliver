import { expect, test } from '@playwright/test';
import { FULL, PAGES, button, heading, live, menu, signedIn } from './helpers.ts';

/** The whole app runs under the policy that the server sends, moving parts and dialogs included. */
test('nothing in the app breaks the strict policy', async ({ page }) => {
  const broken: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) broken.push(m.text()); });
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sample}`));
  });
  await signedIn(page, 'billing/now');
  await live(page);
  for (const [, name, title] of PAGES.toReversed()) {
    await menu(page, name).click();
    await expect(heading(page)).toHaveText(title);
  }
  for (const [view, title] of FULL) {
    await page.evaluate((v) => { location.hash = `#/expenses/${v}`; }, view);
    await expect(heading(page)).toHaveText(title);
    await live(page);
  }
  await page.evaluate(() => { location.hash = '#/expenses/now'; });
  await page.locator('.map li a').first().focus();
  await expect(page.locator('.map .tip')).toBeVisible();
  await page.evaluate(() => { location.hash = '#/expenses/task/TASK-004'; });
  await button(page, 'Let it burn up').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  expect(broken).toEqual([]);
});
