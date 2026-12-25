import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, live, set, signedIn } from './helpers.ts';

/** The message about a new version: when it is there, and when it has to wait. How a version is found
 *  and loaded is in `worker.spec.ts`. */
const message = (page: Page) => page.getByRole('region', { name: 'New version' });
const found = (page: Page) => page.evaluate(() => { window.mock.updates.ready = true; });

test('a new version is said and announced once, and can be closed', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  const spoken = page.locator('p[aria-live]').filter({ hasText: 'A new version of Deliver is ready.' });
  await expect(spoken).toHaveCount(0);
  await found(page);
  await expect(message(page)).toContainText('You can go on as before. Finish what you are writing first: it is lost when the new version loads.');
  await expect(spoken).toHaveCount(1);
  await message(page).getByRole('button', { name: 'Close this message' }).click();
  await expect(message(page)).toHaveCount(0);
});

test('without a connection only the connection is mentioned; the new version comes after it', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await found(page);
  await set(page, { offline: true });
  await expect(page.getByRole('region', { name: 'Connection' })).toBeVisible();
  await expect(message(page)).toHaveCount(0);
  await set(page, { offline: false });
  await live(page);
  await expect(message(page)).toBeVisible();
});

test('closing the message about the connection does not bring the new version forward', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await found(page);
  await expect(message(page)).toBeVisible();
  await set(page, { offline: true });
  const connection = page.getByRole('region', { name: 'Connection' });
  await expect(connection).toContainText('You are offline.');
  await connection.getByRole('button', { name: 'Close this message' }).click();
  await expect(connection).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(message(page)).toHaveCount(0);
  // The stream is back, but the projects are not: still not the time for it.
  let release = (): void => {};
  await page.exposeFunction('released', () => new Promise<void>((done) => { release = done; }));
  await page.evaluate(() => {
    window.mock.controls.gate = (window as unknown as { released: () => Promise<void> }).released();
    window.mock.controls.offline = false;
  });
  await expect(page.getByRole('banner')).toContainText('Updating…', { timeout: 10_000 });
  await page.waitForTimeout(300);
  await expect(message(page)).toHaveCount(0);
  await page.evaluate(() => { window.mock.controls.gate = null; });
  release();
  await live(page);
  await expect(message(page)).toBeVisible();
});

test('a new version is not offered while the page loads its first data', async ({ page }) => {
  await signedIn(page, 'billing/plans', 'latency=0&start=1500');
  await found(page);
  await expect(page.locator('main h1')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  await expect(message(page)).toHaveCount(0);
  await live(page);
  await expect(message(page)).toBeVisible();
});

test('a new version is not offered over a page that is out of date, also when that message is closed', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await page.evaluate(() => { window.mock.controls.setScenario('failing'); window.mock.store.rename('billing', 'Money'); });
  const connection = page.getByRole('region', { name: 'Connection' });
  await expect(connection).toBeVisible();
  await found(page);
  await connection.getByRole('button', { name: 'Close this message' }).click();
  await expect(connection).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(message(page)).toHaveCount(0);
});

for (const [width, height, size] of [[360, 740, '100%'], [390, 844, '200%'], [1280, 800, '100%']] as const) test(`the message moves nothing and fits: ${width}, ${size} text`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.addInitScript((s) => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = s; }), size);
  await signedIn(page, 'billing/plans', FAST);
  await live(page);
  const place = () => page.locator('main h1').boundingBox();
  await page.waitForTimeout(300);
  const before = await place();
  await found(page);
  await expect(message(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await place()).toEqual(before);
  const load = message(page).getByRole('button', { name: 'Load the new version' });
  await expect(load).toBeInViewport({ ratio: 1 });
  expect((await load.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Also with very large text, where the message is short.
  await expect(message(page).getByText('Finish what you are writing first')).toBeInViewport({ ratio: 1 });
  expect(await message(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});
