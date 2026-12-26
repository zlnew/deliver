import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, live, main, signedIn } from './helpers.ts';

/** Long lists: 1,180 tasks and 200 plans. And a row that somebody is on stays, whatever changes around it. */
const count = (page: Page) => page.addInitScript(() => {
  const calls: string[] = [];
  Object.assign(window, { calls });
  addEventListener('DOMContentLoaded', () => {
    const timer = setInterval(() => {
      if (!window.mock) return;
      clearInterval(timer);
      const { api } = window.mock;
      for (const name of Object.keys(api) as (keyof typeof api)[]) {
        const real = api[name] as (...args: unknown[]) => unknown;
        Object.assign(api, { [name]: (...args: unknown[]) => { calls.push(name); return real(...args); } });
      }
    }, 0);
  });
});
const calls = (page: Page) => page.evaluate(() => (window as unknown as { calls: string[] }).calls);

for (const view of ['now', 'plans', 'records', 'beacons'] as const) {
  test(`${view} with a lot of data: short lists, few requests, and quick`, async ({ page }) => {
    await count(page);
    const start = Date.now();
    await signedIn(page, `shop/${view}`);
    await live(page);
    expect(Date.now() - start).toBeLessThan(5000);
    const all = await calls(page);
    // Only whole pages of lists, each at most twice: before and after the live stream opened. Nothing is asked about a single row.
    expect(all.filter((c) => /^get/.test(c))).toEqual([]);
    expect(all.length).toBeLessThan(30);
    expect(await page.evaluate(() => document.querySelectorAll('*').length)).toBeLessThan(2500);
  });
}
test('show more adds rows and puts the focus on the first new one', async ({ page }) => {
  await signedIn(page, 'shop/records');
  await live(page);
  await expect(main(page).locator('summary')).toHaveCount(20);
  await button(page, 'Look deeper, 20 more').press('Enter');
  await expect(main(page).locator('summary')).toHaveCount(40);
  await expect(main(page).locator('summary').nth(20)).toBeFocused();
  await expect(main(page)).toContainText('40 of 1,100');
});
test('search finds a landing that is far down, and says when there is none', async ({ page }) => {
  await signedIn(page, 'shop/records');
  await live(page);
  const field = page.getByRole('searchbox', { name: 'Look among crossings' });
  await field.fill('grt-007');
  await expect(main(page).locator('summary')).toHaveCount(1);
  await field.fill('zebra');
  await expect(main(page)).toContainText('Nothing here is called “zebra”.');
});

test('an open row keeps the focus when others come before it, also beyond the end of the short list', async ({ page }) => {
  await signedIn(page, 'shop/records');
  await live(page);
  const row = main(page).locator('summary').nth(19);
  await row.focus();
  await page.keyboard.press('Enter');
  const name = await row.textContent();
  await page.evaluate(() => {
    const { store } = window.mock;
    for (const t of store.tasks('shop', 'OPEN').filter((x) => x.artifact_hash).slice(0, 3)) store.accept('shop', t.task_key, 'Fine.');
  });
  await expect(main(page)).toContainText('of 1,103');
  const focused = page.locator('summary:focus');
  await expect(focused).toHaveText(name!);
  await expect(main(page).locator('details[open]')).toHaveCount(1);
});
test('a row that moves in its list keeps the focus, and one that goes hands it on', async ({ page }) => {
  await signedIn(page, 'expenses/now');
  await live(page);
  const link = page.getByRole('link', { name: /^Warn when totals are old/ });
  await link.focus();
  // It fails, so it moves to the top.
  await page.evaluate(() => { const { store } = window.mock; store.launch('expenses', 'TASK-006', 'worker-b', 'x'); store.show('expenses', 'TASK-006', 0, false, 'test script', 'No.'); });
  await expect(page.getByRole('link', { name: /Warn when totals are old.*Eclipsed/ })).toBeFocused();
  await page.evaluate(() => { window.mock.store.cancel('expenses', 'TASK-006', 'Late.'); });
  await expect(page.getByRole('link', { name: /^Warn when/ })).toHaveCount(0);
  // Not nowhere: a row beside it, or the title.
  await expect.poll(() => page.evaluate(() => document.activeElement?.matches('main a, main h1'))).toBe(true);
});
test('the page follows a flood of events and is up to date at the end', async ({ page }) => {
  await signedIn(page, 'shop/now', 'latency=30');
  await live(page);
  await page.evaluate(async () => {
    const { store } = window.mock;
    const open = store.tasks('shop', 'OPEN').filter((t) => t.artifact_hash).slice(0, 30);
    for (const t of open) { store.cancel('shop', t.task_key, 'Late.'); await new Promise((done) => { setTimeout(done, 20); }); }
  });
  const left = await page.evaluate(() => window.mock.store.tasks('shop', 'OPEN').length);
  await expect(page.getByRole('heading', { name: /^Out in the dark/ })).toHaveText(`Out in the dark${left}`);
});
