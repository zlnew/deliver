import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, live, set, signedIn } from './helpers.ts';

/** The message about a new version: when it is there, and when it has to wait. How a version is found
 *  and loaded is in `worker.spec.ts`. */
const message = (page: Page) => page.getByRole('region', { name: 'New version' });
const found = (page: Page) => page.evaluate(() => { window.mock.updates.ready = true; });

test('a new version is said and announced once, explained, and can be closed', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const spoken = page.locator('p[aria-live]').filter({ hasText: 'A new version of Deliver is ready.' });
  await expect(spoken).toHaveCount(0);
  await found(page);
  await expect(message(page)).toContainText('You can go on as before. Finish what you are writing first: it is lost when the new version loads.');
  await expect(spoken).toHaveCount(1);
  await message(page).getByRole('button', { name: 'What is a new version of Deliver?' }).click();
  await expect(page.getByRole('group', { name: 'What is a new version of Deliver?' })).toContainText('The page goes on as before until you load it again.');
  await page.keyboard.press('Escape');
  await message(page).getByRole('button', { name: 'Close this message' }).click();
  await expect(message(page)).toHaveCount(0);
});

test('without a connection only the connection is mentioned; the new version comes after it', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await found(page);
  await set(page, { offline: true });
  await expect(page.getByRole('region', { name: 'Connection' })).toBeVisible();
  await expect(message(page)).toHaveCount(0);
  await set(page, { offline: false });
  await live(page);
  await expect(message(page)).toBeVisible();
});

test('while nobody knows if a decision was saved, a new version is not offered', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { writeFault: 'lost-request' });
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click();
  const banner = page.locator('main > div:not([inert])').getByRole('region', { name: 'Pending decision' });
  await expect(banner).toBeVisible();
  await found(page);
  await page.waitForTimeout(300);
  await expect(message(page)).toHaveCount(0);
  await banner.getByRole('button', { name: 'Send again' }).click();
  await expect(banner).toHaveCount(0);
  await expect(message(page)).toBeVisible();
});

for (const [width, height, size] of [[360, 740, '100%'], [390, 844, '200%'], [1440, 900, '100%']] as const) test(`the message moves nothing and fits: ${width}, ${size} text`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.addInitScript((s) => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = s; }), size);
  await signedIn(page, 'billing/attention', FAST);
  await live(page);
  const place = () => page.locator('[data-row]').first().boundingBox();
  await page.waitForTimeout(300);
  const before = await place();
  await found(page);
  await expect(message(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await place()).toEqual(before);
  const load = message(page).getByRole('button', { name: 'Load the new version' });
  await expect(load).toBeInViewport({ ratio: 1 });
  expect((await load.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await message(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});
