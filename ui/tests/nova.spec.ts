import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { heading, live, main, menu, set, signedIn, yes } from './helpers.ts';

/** A star that gets its last light goes nova: once, and only when somebody is there to see it. */
const nova = (page: Page) => page.locator('.nova');
const WORDS = 'A star went nova';
/** How many times the words came, whatever was on the screen between. */
const watch = (page: Page) => page.evaluate(() => {
  Object.assign(window, { novas: 0 });
  new MutationObserver((all) => { for (const n of all.flatMap((m) => [...m.addedNodes])) if (n instanceof HTMLElement && n.matches('.words')) (window as unknown as { novas: number }).novas += 1; })
    .observe(document.querySelector('.nova')!, { childList: true, subtree: true });
});
const novas = (page: Page) => page.evaluate(() => (window as unknown as { novas: number }).novas);
/** The last two proofs of "Split a bill with a friend". */
const prove = (page: Page, checks = [0, 1]) => page.evaluate((all) => {
  const { store } = window.mock;
  if (store.questions('expenses').length) store.answer('expenses', 'TASK-007', 'They stay open.');
  store.launch('expenses', 'TASK-007', 'worker-a', 'x');
  for (const check of all) store.show('expenses', 'TASK-007', check, true, 'test script', 'Fine.');
}, checks);
const bright = (page: Page) => expect(main(page).getByRole('link', { name: /Split a bill with a friend.*2 of 2 planets lit/ })).toBeVisible();

test('the last light of a star: it is said once on any page, it goes by itself, and it does not come again', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  await watch(page);
  await prove(page);
  await expect(nova(page)).toContainText(`${WORDS}Split a bill with a friendEvery planet is lit.`);
  // Nothing under it is held up.
  await menu(page, 'Horizon').click();
  await expect(heading(page)).toHaveText('Event horizon');
  await expect(nova(page)).not.toContainText(WORDS, { timeout: 8000 });
  await menu(page, 'Stars').click();
  await bright(page);
  // More news about a star that shines already is no nova.
  await page.evaluate(() => { window.mock.store.happen('expenses', 'spec.updated', 'SPEC-003'); });
  await page.waitForTimeout(500);
  expect(await novas(page)).toBe(1);
});
test('a proof that is not the last one makes no nova', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  await watch(page);
  await page.evaluate(() => { const { store } = window.mock; store.launch('expenses', 'TASK-006', 'worker-b', 'x'); store.show('expenses', 'TASK-006', 0, true, 'test script', 'Fine.'); });
  await page.waitForTimeout(700);
  expect(await novas(page)).toBe(0);
});
test('your own yes can be the last light', async ({ page }) => {
  await signedIn(page, 'expenses/now');
  await live(page);
  await watch(page);
  await main(page).getByRole('link', { name: /Search as you type/ }).first().click();
  await yes(page, 'Hold to give it light');
  await expect(nova(page)).toContainText(`${WORDS}Find any expense in a second`);
  await expect(page.locator('.toast')).toBeEmpty();
  expect(await novas(page)).toBe(1);
});
test('old news makes no nova: not after a reload, not after a hidden window, not after a lost connection', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  // The app opens and the star shines already.
  await expect(page.getByRole('heading', { name: /^Bright stars/ })).toBeVisible();
  await expect(nova(page)).toBeEmpty();
  await watch(page);
  await set(page, { offline: true });
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  await prove(page);
  await set(page, { offline: false });
  await live(page);
  await bright(page);
  await page.waitForTimeout(400);
  expect(await novas(page)).toBe(0);
  // Nobody looks at the window.
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); window.mock.store.decide('expenses', window.mock.store.project('expenses').attention.find((a) => a.task_key === window.mock.store.tasks('expenses').find((t) => t.title === 'Search as you type')!.task_key)!.attention_key, { decision: 'APPROVE', confirm: true }); });
  await expect(main(page).getByRole('link', { name: /Find any expense in a second.*2 of 2 planets lit/ })).toBeVisible();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(400);
  expect(await novas(page)).toBe(0);
  await page.reload();
  await live(page);
  await page.waitForTimeout(400);
  await expect(nova(page)).toBeEmpty();
});
test('with less motion the words come without the flash', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'expenses/plans');
  await live(page);
  await prove(page);
  await expect(nova(page)).toContainText(WORDS);
  await expect(nova(page).locator('.flash')).toHaveCount(0);
});
