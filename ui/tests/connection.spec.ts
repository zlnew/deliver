import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { PAGES, live, menu, set, signedIn, word } from './helpers.ts';

/** The connection is only mentioned when it is not fine. */
const message = (page: Page) => page.getByRole('region', { name: 'Connection' });
/** Cuts the line once. The app tries again by itself after a second. */
const drop = (page: Page, latency = 0) => page.evaluate((ms) => { window.mock.controls.latency = ms; window.mock.controls.drop(); }, latency);
/** Records every text that the polite region gets, in order. */
const listen = (page: Page) => page.evaluate(() => {
  const region = document.querySelector('[data-spoken]');
  if (!region) throw new Error('no region');
  const said: string[] = [];
  Object.assign(window, { said });
  new MutationObserver(() => said.push(region.textContent ?? '')).observe(region, { characterData: true, childList: true, subtree: true });
});
const said = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said);

test('a healthy connection says nothing at all', async ({ page }) => {
  for (const [width, height] of [[390, 844], [1280, 800]] as const) {
    await page.goto('about:blank');
    await page.setViewportSize({ width, height });
    await signedIn(page, 'billing/plans');
    await live(page);
    await expect(word(page)).toHaveCount(0);
    await expect(message(page)).toHaveCount(0);
    await expect(page.locator('[data-spoken]')).toBeEmpty();
    expect(await page.getByRole('banner').innerText()).not.toMatch(/\b(live|online)\b|connect|updat/i);
    expect(await page.getByRole('banner').innerText()).toMatch(/Made-up sky/);
  }
});

test('a slow start shows "Updating", but is not announced as if something had been wrong', async ({ page }) => {
  await signedIn(page, 'billing/plans', 'latency=0&start=1000');
  await listen(page);
  await expect(word(page)).toHaveText('Light arriving…');
  await live(page);
  await expect(word(page)).toHaveCount(0);
  expect(await said(page)).toEqual([]);
  // After a real drop it is said, and the end of it once.
  await drop(page, 1200);
  await expect(word(page)).toHaveText('Light arriving…');
  await live(page);
  const all = ['Reconnecting. You can still read this page.', 'Updating.', 'Everything is up to date.'];
  expect(await said(page)).toEqual(all);
  // That drop is over. The start of another project is a start again.
  await page.evaluate(() => { location.hash = '#/editorial/now'; });
  await expect(word(page)).toHaveText('Light arriving…');
  await live(page);
  await expect(word(page)).toHaveCount(0);
  expect(await said(page)).toEqual(all);
});

test('ordinary loading and ordinary changes never flash a word', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await listen(page);
  await page.evaluate(() => {
    const slot = document.querySelector('.slot');
    if (!slot) throw new Error('no slot');
    Object.assign(window, { flashes: 0 });
    new MutationObserver(() => { (window as unknown as { flashes: number }).flashes += slot.querySelectorAll('.word').length; }).observe(slot, { childList: true, subtree: true });
  });
  await page.evaluate(() => { window.mock.store.rename('billing', 'Money'); });
  for (const [, name] of PAGES) {
    await menu(page, name).click();
    await page.waitForTimeout(200);
  }
  // Even a drop that is repaired within the delay of "Updating" shows only "Reconnecting".
  await drop(page);
  await expect(word(page)).toHaveText('Reaching out…');
  await live(page);
  expect(await page.evaluate(() => (window as unknown as { flashes: number }).flashes)).toBe(1);
  expect(await said(page)).toEqual(['Reconnecting. You can still read this page.', 'Everything is up to date.']);
});

test('reconnecting and updating appear, and go away', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await listen(page);
  await drop(page, 1200);
  await expect(word(page)).toHaveText('Reaching out…');
  await expect(message(page)).toContainText('The sky went quiet. You can still read what is here.');
  await expect(word(page)).toHaveText('Light arriving…');
  await expect(message(page)).toHaveCount(0);
  await live(page);
  await expect(word(page)).toHaveCount(0);
  expect(await said(page)).toEqual(['Reconnecting. You can still read this page.', 'Updating.', 'Everything is up to date.']);
});

test('offline appears, can be closed, comes back when asked, and goes away', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await listen(page);
  await set(page, { offline: true });
  await expect(message(page)).toContainText(/You are out of reach\. What you see is old light\. It is how it was today at /);
  await message(page).getByRole('button', { name: 'Let this message fade' }).click();
  await expect(message(page)).toHaveCount(0);
  await expect(word(page)).toHaveText('Out of reach');
  // By keyboard too.
  await word(page).focus();
  await page.keyboard.press('Enter');
  await expect(message(page)).toBeVisible();
  // More failed tries are not news.
  await page.waitForTimeout(2500);
  expect((await said(page)).filter((s) => s.startsWith('You are offline'))).toHaveLength(1);
  await set(page, { offline: false });
  await live(page);
});

test('out of date appears, and goes away', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await listen(page);
  await page.evaluate(() => { window.mock.controls.setScenario('failing'); window.mock.store.rename('billing', 'Money'); });
  await expect(message(page)).toContainText('This is old light.');
  await expect(word(page)).toHaveText('Old light');
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await message(page).getByRole('button', { name: 'Look again' }).click();
  await live(page);
  await expect(message(page)).toHaveCount(0);
  expect(await said(page)).toEqual(['This page may be out of date.', 'Everything is up to date.']);
});

/** Where everything is that a person could be about to press or read. */
/** Where everything is. The box around the word has no look of its own; what is beside the word in it counts. */
const places = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('header *, nav *, main :is(h1, h2, p, a, pre)')]
    .filter((e) => !e.closest('.slot') && !e.matches('.end') && e.checkVisibility())
    .map((e, i) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return [`${i} ${e.tagName} ${e.childElementCount ? '' : (e.textContent ?? '').trim().slice(0, 30)}`, [x, y, width, height].map(Math.round).join(' ')];
    }),
));

for (const [width, height] of [[360, 740], [390, 844], [1280, 800]] as const) {
  test(`no state moves anything at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signedIn(page, 'billing/beacons');
    await live(page);
    await page.waitForTimeout(900);
    const before = await places(page);
    await set(page, { offline: true });
    for (const state of ['Reaching out…', 'Out of reach']) {
      await expect(word(page)).toHaveText(state);
      await page.waitForTimeout(250);
      expect(await places(page), state).toEqual(before);
    }
    await set(page, { offline: false });
    await live(page);
    await page.waitForTimeout(300);
    expect(await places(page), 'back').toEqual(before);
  });
}
