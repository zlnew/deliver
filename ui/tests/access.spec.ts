import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { heading, live, row, set, signedIn } from './helpers.ts';

/** What the old UI proved for people who use a keyboard, a screen reader, large text or a small screen,
 *  and the tests of the mockup do not. See docs/ui-test-mapping.md. */
const VIEWS = ['attention', 'specs', 'tasks', 'ledger', 'pulse'];
const dialog = (page: Page) => page.getByRole('dialog');
const visit = async (page: Page, hash: string): Promise<void> => {
  await page.evaluate((h) => { location.hash = `#/${h}`; }, hash);
  await expect(page.locator('main > div')).toHaveCount(1);
  await live(page);
};
/** Everything that was written to the simulated server. */
const written = (page: Page) => page.evaluate(() => window.mock.store.project('billing').events.length);
const press = async (page: Page, key: string, until: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 60; i += 1) {
    if (await until()) return;
    await page.keyboard.press(key);
  }
  throw new Error('The keyboard does not get there');
};
const focused = (page: Page, name: string) => () => page.evaluate((n) => {
  const e = document.activeElement;
  return (e?.getAttribute('aria-label') ?? e?.textContent ?? '').trim() === n;
}, name);
/** Every window that a person can open to change something, and the page that it belongs to. */
const DIALOGS: Record<string, { hash: string; open: (page: Page) => Promise<void> }> = {
  choose: { hash: 'billing/attention/ATN-003', open: (page) => page.getByRole('button', { name: 'Make a decision' }).click() },
  confirm: { hash: 'billing/attention/ATN-003', open: async (page) => { await page.getByRole('button', { name: 'Make a decision' }).click(); await dialog(page).getByRole('button', { name: 'Continue' }).click(); } },
  repin: { hash: 'billing/attention/ATN-001', open: (page) => page.getByRole('button', { name: 'Update to latest spec' }).click() },
  stop: { hash: 'billing/tasks/TASK-009', open: (page) => page.getByRole('button', { name: 'Stop this task' }).click() },
  start: { hash: 'billing/tasks', open: async (page) => { await page.getByLabel(/^Select .*TASK-007$/).check(); await page.getByRole('button', { name: 'Start 1 task' }).click(); } },
  spec: { hash: 'billing/specs', open: (page) => page.getByRole('button', { name: 'Approve this version' }).click() },
  reference: { hash: 'billing/specs/references', open: (page) => page.getByRole('link', { name: /Policy 4\.2/ }).click() },
  export: { hash: 'billing/pulse', open: (page) => page.getByRole('button', { name: 'Export report' }).click() },
};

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
  // axe is put into the page by the test, which the policy of the app forbids.
  test.use({ bypassCSP: true });
  for (const [width, height] of [[390, 844], [820, 1180], [1280, 800]] as const) {
    test(`axe finds nothing on the five views, a detail and the windows at ${width}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await signedIn(page, 'billing/attention');
      await live(page);
      await page.addScriptTag({ path: axe });
      for (const hash of [...VIEWS.map((v) => `billing/${v}`), 'billing/attention/ATN-002', 'billing/tasks/TASK-006']) {
        await visit(page, hash);
        expect.soft(await violations(page), hash).toEqual([]);
      }
      for (const [name, { hash, open }] of Object.entries(DIALOGS)) {
        await visit(page, hash);
        await open(page);
        await expect(dialog(page)).toBeVisible();
        expect.soft(await violations(page), name).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(dialog(page)).toHaveCount(0);
      }
    });
  }
});

test('text has enough contrast on every view and in every window', async ({ page }) => {
  test.setTimeout(40_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const hash of [...VIEWS.map((v) => `billing/${v}`), 'billing/attention/ATN-002']) {
    await visit(page, hash);
    const { seen, bad } = await faint(page, 'body');
    expect.soft(bad, hash).toEqual([]);
    expect(seen, hash).toBeGreaterThan(20);
  }
  for (const [name, { hash, open }] of Object.entries(DIALOGS)) {
    await visit(page, hash);
    await open(page);
    await expect(dialog(page)).toBeVisible();
    expect.soft((await faint(page, 'dialog')).bad, name).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  }
});

test('text stays readable while a decision is being saved, and the window cannot be closed then', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await DIALOGS['confirm']!.open(page);
  await set(page, { latency: 3000 });
  await dialog(page).getByRole('button', { name: 'Approve and finish' }).click();
  await expect(dialog(page).getByRole('button', { name: 'Saving…' })).toBeDisabled();
  // A control that is switched off has no contrast rule. All other text has.
  const { seen, bad } = await faint(page, 'dialog');
  const off = await dialog(page).locator(':disabled').allTextContents();
  expect(seen).toBeGreaterThan(8);
  expect(bad.filter((line) => !off.some((text) => text.trim() && line.startsWith(text.trim())))).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test('the mark around the focused control is thick and bright enough, all the way through a page', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-002');
  await live(page);
  const seen = new Set<string>();
  for (let i = 0; i < 25; i += 1) {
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
      return { name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40), style: style.outlineStyle, width: parseFloat(style.outlineWidth), ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    });
    if (!mark) continue;
    seen.add(mark.name);
    expect.soft(mark.style, mark.name).not.toBe('none');
    expect.soft(mark.width, mark.name).toBeGreaterThanOrEqual(2);
    expect.soft(mark.ratio, mark.name).toBeGreaterThanOrEqual(3);
  }
  expect(seen.size).toBeGreaterThan(12);
});

test('every control in a window is big enough for a finger and nothing is wider than a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const [name, { hash, open }] of Object.entries(DIALOGS)) {
    await visit(page, hash);
    await open(page);
    await expect(dialog(page)).toBeVisible();
    const bad = await dialog(page).evaluate((root) => [...root.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary')].flatMap((e) => {
      if (!e.checkVisibility()) return [];
      const box = (e.matches('input[type=checkbox], input[type=radio]') ? (e.closest('label') ?? e) : e).getBoundingClientRect();
      return box.width < 43.5 || box.height < 43.5 ? [`${e.getAttribute('aria-label') ?? e.textContent?.trim()} ${Math.round(box.width)}x${Math.round(box.height)}`] : [];
    }));
    expect.soft(bad, name).toEqual([]);
    expect.soft(await dialog(page).locator('.body').evaluate((e) => e.scrollWidth - e.clientWidth), name).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  }
});

test('a decision with the keyboard alone: the focus stays in the window and goes on to the list', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await press(page, 'Tab', () => row(page, 'ATN-003').evaluate((e) => e === document.activeElement));
  await page.keyboard.press('Enter');
  await press(page, 'Tab', focused(page, 'Make a decision'));
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('heading', { name: 'What should happen?' })).toBeFocused();
  // Round and round, in both directions, and never to the page behind.
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press(key);
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('dialog') != null)).toBe(true);
    }
  }
  await press(page, 'Tab', focused(page, 'Continue'));
  await page.keyboard.press('Enter');
  await press(page, 'Tab', focused(page, 'Approve and finish'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Approved by you' })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, 'ATN-003')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('main') != null)).toBe(true);
});

test('Escape closes a decision without saving, and the focus is back on the button', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  const before = await written(page);
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Make a decision' })).toBeFocused();
  expect(await written(page)).toBe(before);
});

test('every view can be reached and used with the keyboard alone', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const [name, title] of [['Specs', 'Specs'], ['Tasks', 'Tasks'], ['Records', 'Records'], ['Overview', 'Overview'], ['Review', 'Review']]) {
    await press(page, 'Tab', () => page.evaluate((n) => document.activeElement?.closest('nav') != null && document.activeElement.querySelector('.name')?.textContent === n, name!));
    await page.keyboard.press('Enter');
    await expect(heading(page)).toContainText(title!);
    await expect(heading(page)).toBeFocused();
    await expect(page.locator('nav a[aria-current=page] .name')).toHaveText(title!);
  }
  for (const [i, title] of ['Review', 'Specs', 'Tasks', 'Records', 'Overview'].entries()) {
    await page.keyboard.press(`Alt+${i + 1}`);
    await expect(heading(page)).toContainText(title);
  }
});

test('at 200% zoom nothing runs off the side, and a window can be read and closed', async ({ page }) => {
  // A browser at 200% gives the page half of the pixels.
  await page.setViewportSize({ width: 195, height: 422 });
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const hash of [...VIEWS.map((v) => `billing/${v}`), 'billing/attention/ATN-003']) {
    await visit(page, hash);
    expect.soft(await page.evaluate(() => [...document.querySelectorAll('html, .app, .pane:not([inert] *)')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `${e.className || e.tagName} ${e.scrollWidth}`)), hash).toEqual([]);
  }
  await DIALOGS['confirm']!.open(page);
  // Which part moves is up to the page: the middle of the window, or all of it when lines about the
  // file stand beside the buttons. One of them has to, and it has to bring every part into sight.
  const parts = await dialog(page).evaluate((window) => {
    const all = [window, window.querySelector('.body')!];
    const moves = all.filter((e) => e.scrollHeight > e.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY));
    const inSight = (e: Element): boolean => {
      e.scrollIntoView({ block: 'nearest' });
      const { top, bottom } = e.getBoundingClientRect();
      const box = window.getBoundingClientRect();
      return top >= box.top - 1 && bottom <= box.bottom + 1 && bottom <= innerHeight + 1;
    };
    return {
      wide: all.filter((e) => e.scrollWidth > e.clientWidth + 1).length,
      moves: moves.length,
      hidden: [...window.querySelectorAll('h2, p, textarea, button')].filter((e) => e.checkVisibility() && !e.matches('.sr') && !inSight(e)).map((e) => e.textContent),
    };
  });
  expect(parts).toEqual({ wide: 0, moves: 1, hidden: [] });
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toHaveCount(0);
});

for (const width of [430, 767, 1023, 1024]) {
  test(`no view runs off the side at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signedIn(page, 'billing/attention');
    await live(page);
    for (const hash of [...VIEWS.map((v) => `billing/${v}`), 'billing/attention/ATN-009', 'billing/tasks/TASK-012', 'billing/ledger/webhooks', 'billing/ledger/events']) {
      await visit(page, hash);
      expect.soft(await page.evaluate(() => [...document.querySelectorAll('html, .app, .pane')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `${e.className || e.tagName} ${e.scrollWidth}`)), hash).toEqual([]);
    }
  });
}

test('with less motion nothing moves on any view or in a window', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signedIn(page, 'billing/attention');
  await live(page);
  const moving = () => page.evaluate(() => [...document.querySelectorAll('*')].flatMap((e) => {
    const s = getComputedStyle(e);
    const longest = (list: string): number => Math.max(...list.split(',').map((v) => parseFloat(v) * (v.trim().endsWith('ms') ? 1 : 1000)));
    return longest(s.transitionDuration) > 10 || (s.animationName !== 'none' && longest(s.animationDuration) > 10) ? [`${e.tagName}.${e.className}`] : [];
  }));
  for (const hash of [...VIEWS.map((v) => `billing/${v}`), 'billing/attention/ATN-003']) {
    await visit(page, hash);
    expect.soft(await moving(), hash).toEqual([]);
  }
  await DIALOGS['confirm']!.open(page);
  expect(await moving()).toEqual([]);
});

test('every state is a word, never only a colour', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const hash of ['billing/attention', 'billing/tasks', 'billing/attention/ATN-002', 'billing/ledger']) {
    await visit(page, hash);
    const marks = await page.locator('main > div:not([inert]) :is(.stamp, .strip li, [role=img])').evaluateAll((all) => all.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim()));
    expect(marks.length, hash).toBeGreaterThan(0);
    expect(marks.filter((text) => !/[A-Za-z]{2}/.test(text)), hash).toEqual([]);
  }
  await visit(page, 'billing/tasks');
  await expect(row(page, 'TASK-002')).toContainText('Needs review');
  await expect(row(page, 'TASK-007')).toContainText('Ready');
});

test('no key and no combination of keys decides, starts or stops anything', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  const before = await written(page);
  const keys = [...'abcdefghijklmnoqrstuvwxyz', 'A', 'Y', 'Enter', ' ', 'Control+Enter', 'Meta+Enter', 'Alt+a', 'Meta+a', 'Control+s', 'Delete'];
  for (const hash of ['billing/attention/ATN-003', 'billing/tasks/TASK-007']) {
    await visit(page, hash);
    await page.locator('.ticket h2').focus();
    for (const key of keys) await page.keyboard.press(key);
    await expect(dialog(page)).toHaveCount(0);
  }
  expect(await written(page)).toBe(before);
});

test('a review that changes while somebody decides is said once to a screen reader', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) for (const n of addedNodes) if (n.parentElement?.closest('[role=status], [role=alert], [aria-live]') || (n instanceof Element && n.matches('[role=status], [role=alert]'))) said.push(n.textContent ?? '');
    }).observe(document.body, { subtree: true, childList: true });
    window.mock.store.decideElsewhere('billing', 'ATN-003');
  });
  await expect(dialog(page)).toHaveCount(0);
  const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said.filter((t) => t.includes('changed while you were reviewing it')).length);
  await expect.poll(said).toBe(1);
  // Things that happen to other tasks are not read out one by one.
  await page.evaluate(() => { for (const key of ['ATN-002', 'ATN-004']) window.mock.store.decideElsewhere('billing', key); });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said.length)).toBeLessThanOrEqual(2);
});
