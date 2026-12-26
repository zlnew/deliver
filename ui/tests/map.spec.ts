import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, heading, live, signedIn } from './helpers.ts';

/** The star map. All on it is in the lists too, so these are about the picture and the ways into it. */
const map = (page: Page) => page.getByRole('group', { name: /^Map of your sky/ });
const needs = (page: Page) => page.locator('main section.needs');
const canvas = (page: Page) => page.locator('.map canvas');
const tip = (page: Page) => page.locator('.map .tip');
const star = (page: Page, name: string | RegExp) => map(page).getByRole('link', { name });
const open = async (page: Page, hash = 'expenses/now', calm = true): Promise<void> => {
  if (calm) await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, hash);
  await live(page);
  await expect(page.locator('.map a').first()).toBeAttached();
};
/** All light in the picture, and the picture itself. */
const picture = (page: Page) => page.evaluate(async () => {
  // The canvas is there before the first picture is on it.
  for (const end = performance.now() + 5000; performance.now() < end;) {
    await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
    const c = document.querySelector<HTMLCanvasElement>('.map canvas')!;
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    let light = 0;
    let hash = 0;
    for (let i = 0; i < data.length; i += 4) {
      light += ((data[i]! + data[i + 1]! + data[i + 2]!) * data[i + 3]!) / 255;
      hash = (Math.imul(hash, 31) + data[i]! + data[i + 3]!) | 0;
    }
    if (light > 0) return { light, hash };
  }
  throw new Error('The map stays empty');
});
/** Where a star is: its words stand 20 pixels under it, or 18 over it. */
async function find(page: Page, name: RegExp): Promise<{ x: number; y: number }> {
  await star(page, name).focus();
  await expect(tip(page)).toContainText(name);
  const at = await tip(page).evaluate((e: HTMLElement) => ({ x: parseFloat(e.style.left), y: parseFloat(e.style.top), high: e.offsetHeight }));
  await heading(page).focus();
  await expect(tip(page)).toHaveCount(0);
  // Near the side of a small screen the words do not stand right under it.
  const box = (await canvas(page).boundingBox())!;
  for (const x of [at.x, ...Array.from({ length: Math.ceil(box.width / 16) }, (_, i) => 8 + i * 16)]) for (const y of [at.y - 20, at.y + at.high + 18]) {
    if (y < 0) continue;
    await page.mouse.move(box.x + x, box.y + y);
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    if (await tip(page).filter({ hasText: name }).count()) return { x, y };
  }
  throw new Error(`Nothing is where ${name} should be`);
}

for (const calm of [true, false]) test(`a mouse shows what a star is and opens its plan, ${calm ? 'with less motion' : 'while time runs'}`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, 'expenses/now', calm);
  const at = await find(page, /Monthly totals in a blink/);
  await expect(tip(page)).toContainText('Rising. 1 of 5 planets lit');
  await canvas(page).click({ position: at });
  await expect(page).toHaveURL(/#\/expenses\/plan\/SPEC-002$/);
  await expect(heading(page)).toHaveText('Monthly totals in a blink');
});
test('the keyboard: the map is one stop with a summary, the arrow keys go from star to star, Enter opens one', async ({ page }) => {
  await open(page);
  await expect(map(page)).toHaveAccessibleName('Map of your sky: 1 bright star, 2 rising stars, 1 dark star, 4 nebulas. In the middle is the event horizon. The arrow keys go from star to star.');
  await heading(page).focus();
  await page.keyboard.press('Tab');
  await expect(star(page, 'Split a bill with a friend, Dark. 0 of 2 planets lit')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(star(page, 'A warning before the money is gone, A nebula. It waits for your eyes')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(star(page, 'Monthly totals in a blink, Rising. 1 of 5 planets lit')).toBeFocused();
  await expect(tip(page)).toContainText('Monthly totals in a blink');
  await page.keyboard.press('ArrowRight');
  await expect(star(page, /^Take your expenses with you, A nebula/)).toBeFocused();
  await page.keyboard.press('End');
  await expect(star(page, 'The event horizon, In there is the past')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(star(page, /^Bring in your bank file, Bright\. All 3 planets lit/)).toBeFocused();
  // One stop: the next one is in the lists.
  await page.keyboard.press('Tab');
  await expect(map(page).locator(':focus')).toHaveCount(0);
  await expect(needs(page).getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(star(page, /^Bring in/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page)).toHaveText('Bring in your bank file');
});
test.describe('with a finger', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('the first press shows what it is, the second one opens it', async ({ page }) => {
    await open(page);
    const at = await find(page, /Monthly totals in a blink/);
    await page.mouse.move(5, 5);
    await expect(tip(page)).toHaveCount(0);
    await canvas(page).tap({ position: at });
    await expect(tip(page)).toContainText(/Monthly totals in a blink.*Press again to fly there/s);
    await expect(page).toHaveURL(/now$/);
    await heading(page).tap();
    await expect(tip(page)).toHaveCount(0);
    await canvas(page).tap({ position: at });
    await canvas(page).tap({ position: at });
    await expect(heading(page)).toHaveText('Monthly totals in a blink');
  });
});

test('with less motion it stands still, otherwise it moves, and it can be stopped', async ({ page }) => {
  await open(page);
  const first = await picture(page);
  await page.waitForTimeout(500);
  expect(await picture(page)).toEqual(first);
  await expect(button(page, 'Stop time')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(button(page, 'Stop time')).toBeVisible();
  const moving = await picture(page);
  await expect.poll(() => picture(page)).not.toEqual(moving);
  await button(page, 'Stop time').click();
  await page.mouse.move(5, 5);
  await expect(button(page, 'Let time run')).toBeVisible();
  await expect.poll(async () => { const a = await picture(page); await page.waitForTimeout(200); return (await picture(page)).hash === a.hash; }).toBe(true);
});
/** Counts the pictures that are drawn. */
const count = async (page: Page) => {
  await page.addInitScript(() => {
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    Object.assign(window, { drawn: 0 });
    CanvasRenderingContext2D.prototype.clearRect = function count(...box) { (window as unknown as { drawn: number }).drawn += 1; clear.apply(this, box); };
  });
  const drawn = () => page.evaluate(() => (window as unknown as { drawn: number }).drawn);
  const more = async (): Promise<number> => { await page.waitForTimeout(150); const from = await drawn(); await page.waitForTimeout(300); return (await drawn()) - from; };
  return { drawn, more };
};
test('it draws only while it can be seen', async ({ page }) => {
  const { more } = await count(page);
  await open(page, 'expenses/now', false);
  expect(await more()).toBeGreaterThan(2);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  expect(await more()).toBe(0);
  await page.evaluate(() => scrollTo(0, 0));
  expect(await more()).toBeGreaterThan(2);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  expect(await more()).toBe(0);
});

test('when time is stopped it draws nothing until something happens', async ({ page }) => {
  const { drawn, more } = await count(page);
  const nothing = async (): Promise<void> => {
    await expect.poll(more, { timeout: 10_000 }).toBe(0);
    const from = await drawn();
    await page.waitForTimeout(1000);
    expect(await drawn()).toBe(from);
  };
  await open(page, 'expenses/now', false);
  await button(page, 'Stop time').click();
  await nothing();
  // Pointing at a star still shows its words, and then it is quiet again.
  await star(page, /^Monthly totals/).focus();
  await expect(tip(page)).toContainText('Monthly totals in a blink');
  await nothing();
  // The last proof of a star is still seen: it goes nearer and its flash ends.
  const before = await drawn();
  await page.evaluate(() => {
    const { store } = window.mock;
    store.answer('expenses', 'TASK-007', 'They stay open.');
    store.launch('expenses', 'TASK-007', 'worker-a', 'x');
    for (const check of [0, 1]) store.show('expenses', 'TASK-007', check, true, 'test script', 'Fine.');
  });
  await expect(star(page, /^Split a bill with a friend, Bright/)).toBeAttached();
  await nothing();
  expect(await drawn()).toBeGreaterThan(before + 30);
  await page.setViewportSize({ width: 500, height: 844 });
  await expect.poll(() => canvas(page).evaluate((c: HTMLCanvasElement) => c.width)).toBe(500);
  await button(page, 'Let time run').click();
  expect(await more()).toBeGreaterThan(2);
});

test('a new proof makes its star brighter, and the last one makes it shine in full, where it stays', async ({ page }) => {
  await open(page, 'billing/now');
  await expect(heading(page)).toHaveText('Before the first star');
  await page.evaluate(() => {
    const { store } = window.mock;
    const spec = store.draft('billing', { title: 'Refunds', by: 'worker-a', content: 'x', reqs: Array.from({ length: 14 }, (_, i) => ({ name: `r${i}`, title: `Part ${i}`, checks: [{ name: `c${i}`, text: `Part ${i} works.` }] })) });
    store.approve('billing', spec, 1);
    for (let i = 0; i < 14; i += 1) store.plan('billing', spec, `Task ${i}`, '', [`c${i}`]);
  });
  const prove = (...parts: number[]) => page.evaluate((all) => { const { store } = window.mock; for (const n of all) { const key = `TASK-${String(n + 1).padStart(3, '0')}`; store.launch('billing', key, 'worker-a', 'x'); store.show('billing', key, 0, true, 'test script', 'Fine.'); } }, parts);
  const light = async (words: string): Promise<number> => { await expect(star(page, `Refunds, ${words} planets lit`)).toBeAttached(); return (await picture(page)).light; };
  // Six planets are drawn. The proof of the others shows only in the light of the star itself.
  const dead = await light('Dark. 0 of 14');
  await prove(6);
  const first = (await light('Rising. 1 of 14')) - dead;
  await prove(7, 8, 9, 10, 11, 12, 13);
  const more = (await light('Rising. 8 of 14')) - dead;
  expect(first).toBeGreaterThan(1000);
  // Far more than a star that only gets a little larger.
  expect(more).toBeGreaterThan(first * 2.5);

  await star(page, /^Refunds/).focus();
  await prove(0, 1, 2, 3, 4, 5);
  await expect(star(page, 'Refunds, Bright. All 14 planets lit')).toBeFocused();
  await heading(page).focus();
  expect((await picture(page)).light - dead).toBeGreaterThan(more);
});

test('200 plans and 1,180 tasks: the map groups them, is there soon, and draws fast', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    const real = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (work) => real((now) => { const from = performance.now(); work(now); if (document.querySelector('.map canvas')) times.push(performance.now() - from); });
  });
  await open(page, 'shop/now', false);
  // From the moment the page has its lists, the code and the first picture included.
  const start = Date.now();
  await expect(map(page).getByRole('link')).toHaveCount(37);
  await expect(page.getByRole('link', { name: '164 more stars' })).toBeVisible();
  await page.waitForTimeout(1500);
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  const sorted = times.toSorted((a, b) => a - b);
  const [half, most] = [sorted[Math.floor(sorted.length / 2)]!, sorted[Math.floor(sorted.length * 0.95)]!];
  test.info().annotations.push({ type: 'time', description: `${times.length} pictures, half of them under ${half.toFixed(1)} ms, 95% under ${most.toFixed(1)} ms` });
  console.log(test.info().annotations.at(-1)!.description);
  expect(Date.now() - start).toBeLessThan(4000);
  expect(times.length).toBeGreaterThan(20);
  // A picture has 16.7 ms.
  expect(half).toBeLessThan(8);
});
test('a small screen has fewer stars, and pointing at a row lights its star', async ({ page }) => {
  await open(page, 'shop/now');
  await expect(map(page).getByRole('link')).toHaveCount(15);
  const before = await picture(page);
  await needs(page).getByRole('link').first().focus();
  await expect.poll(() => picture(page)).not.toEqual(before);
});

test('the lists are there first, and stay when the map does not come', async ({ page }) => {
  let answer: () => void = () => {};
  const asked = new Promise<void>((done) => { answer = done; });
  await page.route('**/assets/map-*.js', async (route) => { await asked; await route.abort(); });
  await signedIn(page, 'expenses/now');
  await live(page);
  await expect(needs(page).getByRole('listitem')).toHaveCount(5);
  await expect(canvas(page)).toHaveCount(1);
  await expect(map(page)).toHaveCount(0);
  answer();
  await expect(canvas(page)).toHaveCount(0);
  await needs(page).getByRole('link').first().click();
  await expect(heading(page)).toHaveText('Mark an expense as shared');
});
test('a map that nobody touches comes to rest: it asks for no frames any more, until somebody is there', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    Object.assign(window, { asked: 0 });
    const real = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (work) => { (window as unknown as { asked: number }).asked += 1; return real(work); };
  });
  const { more } = await count(page);
  await open(page, 'expenses/now', false);
  const asked = () => page.evaluate(() => (window as unknown as { asked: number }).asked);
  expect(await more()).toBeGreaterThan(2);
  // Its clock starts with the last thing that changed, and then the stars slow down.
  await page.waitForTimeout(13_000);
  await expect.poll(more, { timeout: 5000 }).toBe(0);
  const before = await asked();
  await page.waitForTimeout(1500);
  expect(await asked()).toBe(before);
  // Nothing else on the page moves either.
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.timeline instanceof DocumentTimeline).length)).toBe(0);
  await canvas(page).hover({ position: { x: 30, y: 30 } });
  expect(await more()).toBeGreaterThan(2);
});
