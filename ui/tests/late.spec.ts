import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, hold, live, main, set, signedIn } from './helpers.ts';

/** What comes too late, or in the middle of something. */
const task = 'expenses/task/TASK-005';
const update = (page: Page) => page.getByRole('region', { name: 'New version' });
const found = (page: Page) => page.evaluate(() => { window.mock.updates.ready = true; });
declare global {
  interface Window { answer: (() => void)[]; free: boolean }
}
/** The next reads of a task are held. Each gets what was true when it was asked, when the test lets it go. */
const holdReads = (page: Page) => page.evaluate(() => {
  const { api } = window.mock;
  const real = api.getTask;
  window.answer = [];
  api.getTask = async (...args) => {
    const then = await real(...args);
    if (!window.free) await new Promise<void>((done) => { window.answer.push(done); });
    return then;
  };
});
/** All that is held arrives, and nothing is held any more. */
const release = (page: Page) => page.evaluate(() => { window.free = true; window.answer.forEach((f) => f()); });
const held = (page: Page, n: number) => expect.poll(() => page.evaluate(() => window.answer.length)).toBeGreaterThanOrEqual(n);

test('a page arrives whole: the old one stays until then, but never longer than a moment', async ({ page }) => {
  await signedIn(page, 'expenses/now');
  await live(page);
  await page.evaluate((to) => {
    // What each title stood over the first time that it was seen, and when.
    const seen: { title: string; list: number; at: number }[] = [];
    Object.assign(window, { seen });
    const look = (): void => {
      const title = document.querySelector('main h1')?.textContent ?? '';
      if (title && title !== seen.at(-1)?.title) seen.push({ title, list: document.querySelectorAll('main section li').length, at: performance.now() - from });
      requestAnimationFrame(look);
    };
    const from = performance.now();
    window.mock.controls.latency = 100;
    look();
    location.hash = `#/${to}`;
  }, task);
  await expect(page.locator('main h1')).toHaveText('Make it fast on an old phone');
  const seen = () => page.evaluate(() => (window as unknown as { seen: { title: string; list: number; at: number }[] }).seen);
  const [, next] = await seen();
  expect(next!.title).toBe('Make it fast on an old phone');
  expect(next!.list).toBeGreaterThan(1);
  // An answer that does not come does not hold the old page back.
  await page.evaluate(() => { window.mock.controls.latency = 8000; const { seen } = window as unknown as { seen: unknown[] }; seen.length = 0; location.hash = '#/expenses/plan/SPEC-001'; });
  const start = Date.now();
  await page.waitForTimeout(150);
  await expect(page.locator('main h1')).toHaveText('Make it fast on an old phone', { timeout: 1 });
  await expect(page.locator('main h1')).toHaveText('Bring in your bank file');
  expect(Date.now() - start).toBeLessThan(1000);
});
test('a late answer to an older request does not replace the answer to a newer one', async ({ page }) => {
  await signedIn(page, 'expenses/plan/SPEC-004');
  await live(page);
  // The plan is one read, so nothing else decides which answer counts.
  await page.evaluate(() => {
    const { api } = window.mock;
    const real = api.getSpec;
    window.answer = [];
    api.getSpec = async (...args) => {
      const then = await real(...args);
      if (args[2] === null) await new Promise<void>((done) => { window.answer.push(done); });
      return then;
    };
    window.mock.queries.invalidateAll();
  });
  await held(page, 1);
  await page.evaluate(() => { window.mock.store.approve('expenses', 'SPEC-004', 2); window.mock.queries.invalidateAll(); });
  await held(page, 2);
  // The newest is answered first, and then the old one, which still says that it is a draft. Whatever is asked
  // after that stays without an answer, so nothing can put it right again.
  await page.evaluate(() => { window.answer.at(-1)!(); });
  await expect(main(page)).toContainText('A dark star');
  await page.evaluate(() => { window.answer[0]!(); });
  await page.waitForTimeout(300);
  await expect(main(page)).toContainText('A dark star');
  await expect(main(page)).not.toContainText('a star yet');
});
test('the line drops while a page loads: the page arrives when it is back, as it is then', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  await holdReads(page);
  await page.evaluate((to) => { location.hash = `#/${to}`; }, task);
  await held(page, 1);
  await set(page, { offline: true });
  await page.evaluate(() => { window.mock.store.cancel('expenses', 'TASK-005', 'Late.'); window.answer.forEach((f) => f()); });
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  await set(page, { offline: false });
  await release(page);
  await expect(main(page)).toContainText('Adrift, nobody waits for it.', { timeout: 10_000 });
  await live(page);
});
test('after a drop nothing can be sent before the page was read again', async ({ page }) => {
  await signedIn(page, task);
  await live(page);
  await holdReads(page);
  await set(page, { offline: true });
  await expect(button(page, 'Let it drift')).toBeDisabled();
  await set(page, { offline: false });
  // The line is back and the reads are on their way. What is on the screen is still from before.
  await held(page, 1);
  await page.waitForTimeout(300);
  await expect(button(page, 'Let it drift')).toBeDisabled();
  await expect(button(page, 'Let it cross in the dark')).toBeDisabled();
  await release(page);
  await expect(button(page, 'Let it drift')).toBeEnabled();
});

for (const [name, act] of [
  ['with the answer still missing', async (page: Page) => {
    await set(page, { writeFault: 'lost-reply' });
    await hold(page, /ignite cycle 2/i);
    await expect(page.getByRole('alert')).toContainText('No echo came back.');
    await found(page);
    await page.waitForTimeout(300);
    // On this page it can still be sent again, so nothing may load the page again.
    await expect(update(page)).toHaveCount(0);
  }],
  ['while it is on its way', async (page: Page) => {
    await set(page, { writeFault: 'lost-reply', latency: 1200 });
    await hold(page, /ignite cycle 2/i);
    await expect(button(page, /ignite cycle 2/i)).toBeDisabled();
    await found(page);
  }],
] as const) test(`somebody leaves a page ${name}: a new version is offered after that`, async ({ page }) => {
  await signedIn(page, 'expenses/plan/SPEC-004');
  await live(page);
  await act(page);
  await set(page, { latency: 0 });
  await page.evaluate(() => { location.hash = '#/expenses/plans'; });
  await expect(update(page)).toBeVisible({ timeout: 10_000 });
});
