import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { live, set, signedIn } from './helpers.ts';

/** How a write is sent. No page writes anything yet, so the tests send one themselves. */
declare global {
  interface Window { sent: InstanceType<typeof window.mock.Submission>; keys: string[] }
}
const send = (page: Page) => page.evaluate(async () => {
  window.sent ??= new window.mock.Submission();
  window.keys ??= [];
  const done = await window.sent.send((o) => { window.keys.push(o.idempotencyKey); return window.mock.api.verifyGrants('billing', o); });
  return { done: done !== undefined, error: window.sent.error?.code ?? null };
});
const keys = (page: Page) => page.evaluate(() => window.keys);
const update = (page: Page) => page.getByRole('region', { name: 'New version' });
const found = (page: Page) => page.evaluate(() => { window.mock.updates.ready = true; });

for (const writeFault of ['lost-reply', 'lost-request'] as const) test(`without an answer (${writeFault}) the same write goes out with the same key, and the next one has its own`, async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  await set(page, { writeFault });
  expect(await send(page)).toEqual({ done: false, error: 'UNKNOWN_OUTCOME' });
  expect(await send(page)).toEqual({ done: true, error: null });
  expect(await send(page)).toEqual({ done: true, error: null });
  const [first, again, next] = await keys(page);
  expect(first).toMatch(/^web-[0-9a-f]{32}$/);
  expect(again).toBe(first);
  expect(next).not.toBe(first);
});
test('a refusal is an answer: the next try is another write', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  await set(page, { writeFault: 'conflict' });
  expect(await send(page)).toEqual({ done: false, error: 'CONFLICT' });
  await send(page);
  const [first, next] = await keys(page);
  expect(next).not.toBe(first);
});
test('nothing is sent while the page is not up to date', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  await set(page, { offline: true });
  expect(await send(page)).toEqual({ done: false, error: null });
  expect(await keys(page)).toEqual([]);
});
for (const end of ['sent again', 'given up'] as const) test(`while nobody knows if a write was saved, a new version is not offered: ${end}`, async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  await set(page, { writeFault: 'lost-reply' });
  await send(page);
  await found(page);
  await page.waitForTimeout(300);
  await expect(update(page)).toHaveCount(0);
  // After this the page has nothing left that a new start could lose.
  if (end === 'sent again') await send(page);
  else await page.evaluate(() => window.sent.giveUp());
  await expect(update(page)).toBeVisible();
});
