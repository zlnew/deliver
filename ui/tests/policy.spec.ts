import { expect, test } from '@playwright/test';
import { live, signedIn } from './helpers.ts';

/** The whole app runs under the policy that the server sends, moving parts and dialogs included. */
test('nothing in the app breaks the strict policy', async ({ page }) => {
  const broken: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) broken.push(m.text()); });
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sample}`));
  });
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await page.locator('.ticket footer button.primary').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.keyboard.press('Escape');
  for (const view of ['Specs', 'Tasks', 'Records', 'Overview', 'Review']) {
    await page.locator('nav').getByRole('link', { name: new RegExp(`^${view}`) }).click();
    await expect(page.locator('main > div:not([inert]) h1').first()).toContainText(view);
  }
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  expect(broken).toEqual([]);
});
