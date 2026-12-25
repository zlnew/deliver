import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, galaxy, live, set, signedIn } from './helpers.ts';

/** Where the event stream starts, when it is tried again, and what it makes fresh (REST contract §6.4). */
const starts = (page: Page) => page.evaluate(() => [...window.mock.controls.starts]);
const newest = (page: Page) => page.evaluate(() => window.mock.store.project('billing').events.at(-1)?.event_id);
const rename = (page: Page, name: string) => page.evaluate((n) => window.mock.store.rename('billing', n), name);
const name = (page: Page) => galaxy(page).locator('option:checked');

test('the first start asks for now; a reconnect names the last event', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  expect(await starts(page)).toEqual([null]);
  await rename(page, 'Money');
  await expect(name(page)).toHaveText('Money');
  const last = await newest(page);
  await page.evaluate(() => window.mock.controls.drop());
  await expect.poll(() => starts(page)).toEqual([null, last]);
  await live(page);
});
test('lost before the start frame: the position comes from the history, never from now again', async ({ page }) => {
  await signedIn(page, 'billing/now', `${FAST}&start=60000`);
  await expect.poll(() => starts(page)).toEqual([null]);
  await page.evaluate(() => { window.mock.controls.startDelay = 0; window.mock.controls.drop(); window.mock.store.rename('billing', 'Money'); });
  const last = await newest(page);
  await live(page);
  expect(await starts(page)).toEqual([null, last]);
  // What happened in between is not missing.
  await expect(name(page)).toHaveText('Money');
});
test('a position that the server does not know is forgotten at once', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  await page.evaluate(() => { window.mock.controls.forgetPosition = true; window.mock.controls.drop(); });
  const last = await newest(page);
  // From now, then the position it had, which is refused, then the one that the history has.
  await expect.poll(() => starts(page)).toEqual([null, last, last]);
  await live(page);
});
test('a list that was read before the stream started is read again after it', async ({ page }) => {
  await signedIn(page, 'billing/now', `${FAST}&start=2000`);
  await expect(name(page)).toHaveText('Payments');
  await expect.poll(() => starts(page)).toEqual([null]);
  // Something happens that no event will tell, then the stream starts.
  await page.evaluate(() => { window.mock.store.project('billing').name = 'Renamed before the start'; });
  await live(page);
  await expect(name(page)).toHaveText('Renamed before the start');
});
test('new tries come after 1, 2, 4, 8, 15 and then every 30 seconds', async ({ page }) => {
  await page.clock.install();
  await signedIn(page, 'billing/now');
  await live(page);
  await page.clock.pauseAt(Date.now() + 60_000);
  await set(page, { offline: true });
  const tries = () => page.evaluate(() => window.mock.controls.starts.length);
  for (const [i, seconds] of [1, 2, 4, 8, 15, 30, 30].entries()) {
    // A try needs a moment to fail: 40 ms here.
    await page.clock.runFor(seconds * 1000 - 50);
    expect(await tries(), `before ${seconds} s`).toBe(1 + i);
    await page.clock.runFor(90);
    expect(await tries(), `after ${seconds} s`).toBe(2 + i);
  }
});
test('an event that comes twice is used once', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  const again = await page.evaluate(async () => {
    const { store, controls } = window.mock;
    const subscribe = store.subscribe.bind(store);
    let send: Parameters<typeof store.subscribe>[0] = () => {};
    store.subscribe = (fn) => { send = fn; return subscribe(fn); };
    controls.drop();
    const tries = controls.starts.length;
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    while (controls.starts.length === tries || document.querySelector<HTMLElement>('.app')?.dataset['connection'] !== 'healthy') await pause(50);
    let reads = 0;
    const view = store.view.bind(store);
    store.view = (...a) => { reads += 1; return view(...a); };
    store.rename('billing', 'Money');
    await pause(400);
    const first = reads;
    reads = 0;
    // The last one again, and the first of all.
    const { events } = store.project('billing');
    send(events.at(-1)!);
    send(events[0]!);
    await pause(400);
    return [first > 0, reads];
  });
  expect(again).toEqual([true, 0]);
});
