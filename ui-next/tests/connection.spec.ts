import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { live, set, signedIn } from './helpers.ts';

/** Round 4: the connection is only mentioned when it is not fine. */
const word = (page: Page) => page.getByRole('banner').locator('.slot button');
const message = (page: Page) => page.getByRole('region', { name: 'Connection' });
const decide = (page: Page) => page.getByRole('button', { name: 'Make a decision' });
const why = (page: Page) => page.locator('[data-why]').filter({ hasText: /\S/ });
/** Cuts the line once. The app tries again by itself after a second. */
const drop = (page: Page, latency = 0) => page.evaluate((ms) => { window.mock.controls.latency = ms; window.mock.controls.drop(); }, latency);
const goStale = (page: Page) => page.evaluate(() => { window.mock.controls.setScenario('failing'); window.mock.store.decideElsewhere('billing', 'ATN-004'); });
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
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await page.goto('about:blank');
    await page.setViewportSize({ width, height });
    await signedIn(page, 'billing/attention/ATN-003');
    await live(page);
    await expect(word(page)).toHaveCount(0);
    await expect(message(page)).toHaveCount(0);
    await expect(why(page)).toHaveCount(0);
    await expect(page.locator('[data-spoken]')).toBeEmpty();
    expect(await page.getByRole('banner').innerText()).not.toMatch(/\b(live|online)\b|connect|updat/i);
    expect(await page.getByRole('banner').innerText()).toMatch(/\bDemo\b/);
    await expect(decide(page)).toBeEnabled();
  }
});

test('a slow start shows "Updating", but is not announced as if something had been wrong', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003', 'latency=0&start=1000');
  await listen(page);
  await expect(word(page)).toHaveText('Updating…');
  await expect(decide(page)).toBeDisabled();
  await live(page);
  await expect(word(page)).toHaveCount(0);
  await expect(decide(page)).toBeEnabled();
  expect(await said(page)).toEqual([]);
  // After a real drop it is said, and the end of it once.
  await drop(page, 1200);
  await expect(word(page)).toHaveText('Updating…');
  await live(page);
  const all = ['Reconnecting. You can read, but not decide.', 'Updating.', 'Everything is up to date.'];
  expect(await said(page)).toEqual(all);
  // That drop is over. The start of another project is a start again.
  await page.evaluate(() => { location.hash = '#/editorial/attention'; });
  await expect(word(page)).toHaveText('Updating…');
  await live(page);
  await expect(word(page)).toHaveCount(0);
  expect(await said(page)).toEqual(all);
});

test('ordinary loading and ordinary changes never flash a word', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await listen(page);
  await page.evaluate(() => {
    const slot = document.querySelector('.slot');
    if (!slot) throw new Error('no slot');
    Object.assign(window, { flashes: 0 });
    new MutationObserver(() => { (window as unknown as { flashes: number }).flashes += slot.querySelectorAll('button').length; }).observe(slot, { childList: true, subtree: true });
  });
  await page.evaluate(() => { window.mock.store.decideElsewhere('billing', 'ATN-004'); });
  for (const name of ['Tasks', 'Records', 'Overview', 'Review']) {
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await page.waitForTimeout(200);
  }
  // Even a drop that is repaired within the delay of "Updating" shows only "Reconnecting".
  await drop(page);
  await expect(word(page)).toHaveText('Reconnecting…');
  await live(page);
  expect(await page.evaluate(() => (window as unknown as { flashes: number }).flashes)).toBe(1);
  expect(await said(page)).toEqual(['Reconnecting. You can read, but not decide.', 'Everything is up to date.']);
});

test('updating and reconnecting appear, say why deciding is off, and go away', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await listen(page);
  await drop(page, 1200);
  await expect(word(page)).toHaveText('Reconnecting…');
  await expect(message(page)).toContainText('The connection dropped. You can read, and decide again when it is back.');
  await expect(decide(page)).toBeDisabled();
  await expect(why(page)).toHaveText('Reconnecting. This works again right after.');
  await expect(word(page)).toHaveText('Updating…');
  await expect(message(page)).toHaveCount(0);
  await expect(decide(page)).toBeDisabled();
  await expect(why(page)).toHaveText('Updating. This works again in a moment.');
  await live(page);
  await expect(word(page)).toHaveCount(0);
  await expect(why(page)).toHaveCount(0);
  await expect(decide(page)).toBeEnabled();
  expect(await said(page)).toEqual(['Reconnecting. You can read, but not decide.', 'Updating.', 'Everything is up to date.']);
});

test('offline appears, can be closed, is explained, and goes away', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await listen(page);
  await set(page, { offline: true });
  await expect(message(page)).toContainText('Offline: you can read what is saved, but you cannot decide until you are back.');
  await expect(why(page)).toHaveText('You are offline. This works when you are back.');
  await message(page).getByRole('button', { name: 'Close this message' }).click();
  await expect(message(page)).toHaveCount(0);
  await expect(word(page)).toHaveText('Offline');
  await expect(why(page)).toBeVisible();
  // By keyboard too.
  await word(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('Offline');
  await page.keyboard.press('Escape');
  await expect(word(page)).toBeFocused();
  // More failed tries are not news.
  await page.waitForTimeout(2500);
  expect((await said(page)).filter((s) => s.startsWith('Offline'))).toHaveLength(1);
  await set(page, { offline: false });
  await live(page);
  await expect(decide(page)).toBeEnabled();
});

test('out of date appears, does not stop a decision, and goes away', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await listen(page);
  await goStale(page);
  await expect(message(page)).toContainText('This page may be out of date.');
  await expect(word(page)).toHaveText('Out of date');
  await expect(decide(page)).toBeEnabled();
  await expect(why(page)).toHaveCount(0);
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await message(page).getByRole('button', { name: 'Try again' }).click();
  await live(page);
  await expect(message(page)).toHaveCount(0);
  expect(await said(page)).toEqual(['This page may be out of date.', 'Everything is up to date.']);
});

/** Where everything is that a person could be about to press or read. */
const places = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('header *, nav *, main > div:not([inert]) :is(h1, h2, p, button, a, summary, dl), dialog *')]
    .filter((e) => !e.closest('.slot, [data-why]') && e.checkVisibility())
    .map((e, i) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return [`${i} ${e.tagName} ${e.childElementCount ? '' : (e.textContent ?? '').trim().slice(0, 30)}`, [x, y, width, height].map(Math.round).join(' ')];
    }),
));

for (const [width, height] of [[360, 740], [390, 844], [1440, 900]] as const) {
  test(`no state moves anything at ${width}`, async ({ page }) => {
    test.setTimeout(40_000);
    await page.setViewportSize({ width, height });
    for (const [hash, open] of [['billing/attention/ATN-003', false], ['billing/attention/ATN-003', true], ['billing/specs', false], ['billing/tasks/TASK-009', false]] as const) {
      await page.goto('about:blank');
      await signedIn(page, hash);
      await live(page);
      if (open) {
        await decide(page).click();
        await page.getByRole('button', { name: 'Continue' }).click();
      }
      await page.waitForTimeout(400);
      const before = await places(page);
      await set(page, { offline: true });
      for (const state of ['Reconnecting…', 'Offline']) {
        await expect(word(page)).toHaveText(state);
        await page.waitForTimeout(250);
        expect(await places(page), `${hash} ${open ? 'in the dialog' : ''} ${state}`).toEqual(before);
      }
      await set(page, { offline: false });
      await live(page);
      await page.waitForTimeout(300);
      expect(await places(page), `${hash} back`).toEqual(before);
    }
  });
}

test('every action that the connection switches off has its reason in the same bar', async ({ page }) => {
  const cases: [string, string | null, RegExp][] = [
    ['billing/attention/ATN-003', null, /^(Make a decision|Other choices)$/],
    ['billing/specs', null, /^Approve this version$/],
    ['billing/tasks/TASK-009', null, /^Stop this task$/],
    ['billing/tasks?state=READY', 'TASK-007', /^Start 1 task$/],
    ['billing/ledger', null, /^Verify receipts$/],
    ['billing/ledger/webhooks', null, /^(Turn off|Send failed again)$/],
  ];
  for (const [hash, select, name] of cases) {
    await page.goto('about:blank');
    await signedIn(page, hash);
    await live(page);
    if (select) await page.getByLabel(new RegExp(`^Select .*${select}$`)).check();
    await set(page, { offline: true });
    const button = page.getByRole('button', { name }).first();
    await expect(button, hash).toBeDisabled();
    await expect(why(page).first(), hash).toBeVisible();
    // Close by: on a phone at most one more button lies between them.
    const gap = await button.evaluate((b) => {
      const own = b.getBoundingClientRect();
      return Math.min(...[...document.querySelectorAll('[data-why]')].filter((e) => e.textContent && e.checkVisibility()).map((e) => {
        const r = e.getBoundingClientRect();
        return Math.max(0, r.top - own.bottom, own.top - r.bottom);
      }));
    });
    expect(gap, hash).toBeLessThan(100);
    await set(page, { offline: false });
  }
});
