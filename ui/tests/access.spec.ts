import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, FULL, PAGES, choose, galaxy, heading, help, drift, live, menu, set, signedIn } from './helpers.ts';

/** Keyboard, screen reader, large text and small screens. */
const SIZES = [[390, 844], [1280, 800]] as const;
/** What people have: phones, a tablet, and windows from small to very wide. */
const WIDE = [[360, 740], [820, 1180], [1024, 768], [1440, 900], [1920, 1080]] as const;
const dialog = (page: Page) => page.getByRole('dialog');
const visit = async (page: Page, view: string, title: string, slug = 'billing'): Promise<void> => {
  await page.evaluate((to) => { location.hash = to; }, `#/${slug}/${view}`);
  await expect(heading(page)).toHaveText(title);
  await live(page);
};
const sideways = (page: Page) => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('header, nav, main, dialog, [aria-label="New version"]')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `${e.tagName} ${e.scrollWidth}`));
const axe = 'node_modules/axe-core/axe.min.js';
const violations = (page: Page) => page.evaluate(async () => {
  const { axe } = window as unknown as { axe: { run(root: Document, o: object): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
  return (await axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
});
/** Contrast of every visible text against the colours behind it, with transparency worked out. */
const faint = (page: Page, root: string) => page.evaluate((selector) => {
  type Rgb = [number, number, number];
  const parse = (text: string): number[] => { const p = (/rgba?\(([^)]+)\)/.exec(text)?.[1] ?? '0,0,0,0').split(',').map(Number); return p.length === 3 ? [...p, 1] : p; };
  const over = ([r, g, b, a]: number[], under: Rgb): Rgb => [r! * a! + under[0] * (1 - a!), g! * a! + under[1] * (1 - a!), b! * a! + under[2] * (1 - a!)];
  const light = (c: Rgb): number => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * r! + .7152 * g! + .0722 * b!; };
  let seen = 0;
  const bad = [...document.querySelectorAll<HTMLElement>(`${selector} *`)].flatMap((e) => {
    const text = [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim();
    const box = e.getBoundingClientRect();
    if (!text || e.closest('[inert], [aria-hidden=true]') || !e.checkVisibility({ visibilityProperty: true }) || box.width < 2) return [];
    seen += 1;
    let under: Rgb = [0, 0, 0];
    let opacity = 1;
    const chain: Element[] = [];
    for (let at: Element | null = e; at; at = at.parentElement) chain.unshift(at);
    for (const at of chain) {
      const style = getComputedStyle(at);
      opacity *= Number(style.opacity);
      const back = parse(style.backgroundColor);
      under = over([back[0]!, back[1]!, back[2]!, back[3]! * Number(style.opacity)], under);
    }
    const style = getComputedStyle(e);
    const [r, g, b, a] = parse(style.color);
    const [front, behind] = [light(over([r!, g!, b!, a! * opacity], under)), light(under)];
    const ratio = (Math.max(front, behind) + .05) / (Math.min(front, behind) + .05);
    const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
    return ratio < (large ? 3 : 4.5) ? [`${text.slice(0, 40)}: ${ratio.toFixed(2)}`] : [];
  });
  return { seen, bad };
}, root);

test.describe('with axe', () => {
  // axe is put into the page as a script, which the policy forbids.
  test.use({ bypassCSP: true });
  for (const [width, height] of [...SIZES, ...WIDE]) test(`no findings on any page, in the help and at the sign-in at ${width}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/?${FAST}`);
    await expect(page.getByLabel('Your key, the access token')).toBeVisible();
    await page.addScriptTag({ path: axe });
    expect.soft(await violations(page), 'sign in').toEqual([]);
    await page.goto('about:blank');
    await signedIn(page, 'billing/now');
    await live(page);
    await page.addScriptTag({ path: axe });
    for (const [view, , title] of PAGES) {
      await visit(page, view, title);
      expect.soft(await violations(page), view).toEqual([]);
    }
    for (const [view, title] of FULL) {
      await visit(page, view, title, 'expenses');
      expect.soft(await violations(page), view).toEqual([]);
    }
    await visit(page, 'task/TASK-004', 'Show totals while they load', 'expenses');
    await choose(page);
    expect.soft(await violations(page), 'all choices').toEqual([]);
    await page.getByRole('button', { name: /^Let it burn up/ }).click();
    await expect(page.getByRole('dialog', { name: 'Let it burn up?' })).toBeVisible();
    expect.soft(await violations(page), 'dialog').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Do you see it?' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await drift(page);
    await page.getByRole('button', { name: 'Look again' }).click();
    await expect(page.getByRole('button', { name: 'Send it to cycle 2' })).toBeVisible();
    expect.soft(await violations(page), 'changed plan').toEqual([]);
    await page.keyboard.press('?');
    expect.soft(await violations(page), 'help').toEqual([]);
    await page.keyboard.press('Escape');
    await set(page, { offline: true });
    await expect(page.getByRole('region', { name: 'Connection' })).toContainText('You are out of reach.');
    expect.soft(await violations(page), 'offline').toEqual([]);
  });
});

test('text has enough contrast on every page and in the help', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/now');
  await live(page);
  for (const [view, , title] of PAGES) {
    await visit(page, view, title);
    const { seen, bad } = await faint(page, 'body');
    expect(seen, view).toBeGreaterThan(5);
    expect.soft(bad, view).toEqual([]);
  }
  for (const [view, title] of FULL) {
    await visit(page, view, title, 'expenses');
    expect.soft((await faint(page, 'body')).bad, view).toEqual([]);
  }
  await page.keyboard.press('?');
  const { seen, bad } = await faint(page, 'dialog');
  expect(seen).toBeGreaterThan(20);
  expect(bad).toEqual([]);
});

test('the mark around the focused control is thick and bright enough, all the way through a page', async ({ page }) => {
  await signedIn(page, 'billing/beacons');
  await live(page);
  const seen = new Set<string>();
  for (let i = 0; i < 16; i += 1) {
    await page.keyboard.press('Tab');
    const mark = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const parse = (text: string): number[] => { const p = (/rgba?\(([^)]+)\)/.exec(text)?.[1] ?? '0,0,0,0').split(',').map(Number); return p.length === 3 ? [...p, 1] : p; };
      const light = (c: number[]): number => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * r! + .7152 * g! + .0722 * b!; };
      const style = getComputedStyle(e);
      // The mark is drawn inside the control, except around a filled button.
      const inside = parseFloat(style.outlineOffset) < 0;
      let under = [0, 0, 0];
      const chain: Element[] = [];
      for (let at = inside ? e : e.parentElement; at; at = at.parentElement) chain.unshift(at);
      for (const at of chain) { const back = parse(getComputedStyle(at).backgroundColor); under = under.map((v, k) => back[k]! * back[3]! + v * (1 - back[3]!)); }
      const line = parse(style.outlineColor);
      const [a, b] = [light(line.slice(0, 3).map((v, k) => v * line[3]! + under[k]! * (1 - line[3]!))), light(under)];
      return { name: (e.getAttribute('aria-label') ?? (e as HTMLInputElement).labels?.[0]?.textContent ?? e.textContent ?? '').trim().slice(0, 40), style: style.outlineStyle, width: parseFloat(style.outlineWidth), ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    });
    if (!mark) continue;
    seen.add(mark.name);
    expect.soft(mark.style, mark.name).not.toBe('none');
    expect.soft(mark.width, mark.name).toBeGreaterThanOrEqual(2);
    expect.soft(mark.ratio, mark.name).toBeGreaterThanOrEqual(3);
  }
  // The project, the help, four pages and the form. The way past the menu comes before the first of them.
  expect([...seen]).toEqual(expect.arrayContaining(['Fly to the page', 'Galaxy, your project', 'What the light means', 'Sky', 'Stars', 'Horizon', 'Beacons']));
});

for (const [width, height] of SIZES) test(`the keyboard alone reaches every page, the project and the help at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await signedIn(page, 'billing/now');
  await live(page);
  // Past the menu, to the page.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Fly to the page' })).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(heading(page)).toBeFocused();
  for (const [, name, title] of PAGES.slice(1)) {
    await menu(page, name).focus();
    await page.keyboard.press('Enter');
    await expect(heading(page)).toHaveText(title);
    await expect(heading(page)).toBeFocused();
  }
  // Each key opens another project at once. A moment later its title takes the focus, and a key pressed before that is lost.
  for (const [key, slug] of [['p', 'editorial'], ['ArrowDown', 'expenses']] as const) {
    await galaxy(page).focus();
    await page.keyboard.press(key);
    await expect(galaxy(page)).toHaveValue(slug);
    await expect(heading(page)).toBeFocused();
  }
  await expect(help(page)).toBeVisible();
  await help(page).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Tab');
  // The focus stays in the window.
  for (let i = 0; i < 4; i += 1) {
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement!.closest('dialog') !== null)).toBe(true);
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Escape');
  await expect(help(page)).toBeFocused();
});

for (const width of [320, 360, 390, 430, 767, 820, 899, 900, 1024, 1280, 1440, 1920]) test(`no sideways scroll and nothing too small for a finger at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/now');
  await live(page);
  const small = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, select, input, a[href]')].flatMap((e) => {
    // A press on the words of a box counts too, and a link in a sentence is as high as its line.
    const box = ((e.matches('[type=checkbox]') && e.closest('label')) || e).getBoundingClientRect();
    return e.checkVisibility() && !e.matches('.link, .path a, dd a') && (box.height < 43.5 || box.width < 43.5) ? [`${e.textContent?.trim()} ${Math.round(box.width)}x${Math.round(box.height)}`] : [];
  }));
  for (const [view, , title] of PAGES) {
    await visit(page, view, title);
    expect(await sideways(page), view).toEqual([]);
    expect(await small(), view).toEqual([]);
  }
  for (const [view, title] of FULL) {
    await visit(page, view, title, 'expenses');
    expect.soft(await sideways(page), view).toEqual([]);
    expect.soft(await small(), view).toEqual([]);
  }
  for (const view of ['now', 'plans', 'records', 'beacons', 'plan/SPEC-200', 'task/TASK-1101', 'task/TASK-1112']) {
    await page.evaluate((v) => { location.hash = `#/shop/${v}`; }, view);
    await live(page);
    expect.soft(await sideways(page), `shop ${view}`).toEqual([]);
  }
  await page.keyboard.press('?');
  expect(await sideways(page)).toEqual([]);
  expect(await small()).toEqual([]);
  await page.keyboard.press('Escape');
  await page.goto(`/?${FAST}#/${'long'.repeat(40)}/now`);
  await expect(heading(page)).toHaveText('No such galaxy');
  expect(await sideways(page)).toEqual([]);
});

test('with twice the text size on a phone nothing runs off the side, and the help can be read and closed', async ({ page }) => {
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
  await signedIn(page, 'billing/now');
  await live(page);
  await page.evaluate(() => window.mock.store.rename('billing', 'A project with a very long name indeed'));
  for (const [view, , title] of PAGES) {
    await visit(page, view, title);
    expect(await sideways(page), view).toEqual([]);
  }
  for (const [view, title] of FULL) {
    await visit(page, view, title, 'expenses');
    expect.soft(await sideways(page), view).toEqual([]);
  }
  await expect(help(page)).toBeInViewport({ ratio: 1 });
  await help(page).click();
  expect(await sideways(page)).toEqual([]);
  const close = dialog(page).getByRole('button', { name: 'Return to the sky' });
  await close.scrollIntoViewIfNeeded();
  await close.click();
  await expect(dialog(page)).toHaveCount(0);
});

test('a page comes by its light and nothing else moves, and with less motion nothing does', async ({ page }) => {
  await signedIn(page, 'billing/now');
  await live(page);
  /** The most animations at one time while the page changed, and what they change. */
  const moving = (to: string) => page.evaluate(async (view) => {
    let most = 0;
    const what = new Set<string>();
    location.hash = `#/billing/${view}`;
    for (let i = 0; i < 20; i += 1) {
      await new Promise(requestAnimationFrame);
      const running = document.getAnimations().filter((a) => a.playState === 'running' && a.timeline instanceof DocumentTimeline);
      most = Math.max(most, running.length);
      for (const a of running) {
        // Nothing goes on for ever, and nothing takes long.
        if (Number(a.effect!.getComputedTiming().endTime) > 500) what.add('long');
        for (const step of (a.effect as KeyframeEffect).getKeyframes()) for (const name of Object.keys(step)) if (!/^(offset|computedOffset|easing|composite)$/.test(name)) what.add(name);
      }
    }
    return { most, what: [...what].filter((x) => !/color|opacity/i.test(x)) };
  }, to);
  const usual = await moving('plans');
  expect(usual.most).toBeGreaterThan(0);
  expect(usual.what).toEqual([]);
  await page.waitForTimeout(900);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const less = await moving('beacons');
  expect(less.most).toBe(0);
  await page.keyboard.press('?');
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.timeline instanceof DocumentTimeline).length)).toBe(0);
});
