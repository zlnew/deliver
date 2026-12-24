import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, heading, live, row, set, signedIn, token } from './helpers.ts';

const guide = (page: Page) => page.getByRole('dialog').filter({ hasText: /Step \d of 4/ });
/** What the text size setting of a phone does to `rem`. */
const largeText = (page: Page) => page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));

test('the demo opens without typing and says that it is a demo', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  await expect(page.getByText('Nothing is real, so you cannot break anything.')).toBeVisible();
  await page.getByRole('button', { name: 'Open the demo' }).click();
  await expect(guide(page)).toBeVisible();
  expect(await token(page)).toBe('demo');
  await page.getByRole('button', { name: 'Skip the tour' }).click();
  await live(page);
  await page.reload();
  await live(page);
  await expect(heading(page)).toContainText('Review');
});

test('the demo button explains a failure and works on the next try', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  // The first request has to be answered, or going offline replaces the sign-in page.
  await expect(page.getByRole('button', { name: 'Open the demo' })).toBeVisible();
  await set(page, { offline: true });
  await page.getByRole('button', { name: 'Open the demo' }).click();
  await expect(page.getByRole('alert')).toContainText('Deliver cannot be reached');
  await set(page, { offline: false });
  await page.getByRole('button', { name: 'Open the demo' }).click();
  await live(page);
});

test('the guide has four steps, opens once, and Help opens it again', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  await page.getByRole('button', { name: 'Open the demo' }).click();
  for (const title of ['Welcome to Deliver', 'Start with Review', 'You decide, then confirm']) {
    await expect(guide(page).getByRole('heading', { level: 2 })).toHaveText(title);
    await expect(guide(page).getByRole('heading', { level: 2 })).toBeFocused();
    await guide(page).getByRole('button', { name: 'Next' }).click();
  }
  await guide(page).getByRole('button', { name: 'Start reviewing' }).click();
  await expect(guide(page)).toHaveCount(0);
  await page.reload();
  await live(page);
  await expect(guide(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByRole('button', { name: 'Take the short tour' }).click();
  await expect(guide(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the glossary explains every internal word and can be searched', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Help' });
  const terms = dialog.locator('dl > div');
  for (const word of ['specification', 'Requirement', 'acceptance check', 'Task', 'attestation', 'delivery grant', 'outbox', 'webhook', 'spec drift', 'repin', 'Fingerprint', 'override']) {
    await expect(terms.filter({ hasText: word }).first(), word).toBeAttached();
  }
  const search = dialog.getByLabel('Search words');
  await search.fill('webhook');
  await expect(terms).toHaveCount(1);
  await expect(terms).toContainText('An automatic message from Deliver to another system');
  await search.fill('zebra');
  await expect(dialog.getByRole('status')).toContainText('No word matches');
});

test('a word is explained in place, by keyboard, and leads to the glossary', async ({ page }) => {
  await signedIn(page, 'billing/specs');
  await live(page);
  const button = page.getByRole('button', { name: 'What is a spec?' });
  await button.focus();
  await page.keyboard.press('Enter');
  const tip = page.getByRole('group', { name: 'What is a spec?' });
  await expect(tip).toContainText('The written agreement of what has to be made');
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await tip.getByRole('button', { name: 'See all words' }).click();
  await expect(page.locator('[data-term="spec"]')).toBeFocused();
  await expect(page.locator('[data-term="spec"]')).toBeInViewport();
});

test('screens use plain words; codes stay in the exact text', async ({ page }) => {
  test.setTimeout(40_000);
  await signedIn(page, 'billing/attention');
  await live(page);
  const jargon = /\b(attestations?|grants?|outbox|webhooks?|drift|repin|gates?|dispatch(ed)?|hash|payload|override|idempoten\w+|[A-Z]+_[A-Z_]+)\b/i;
  const hashes = [
    'billing/attention', 'billing/attention?status=RESOLVED', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `billing/attention/ATN-00${n}`),
    'billing/specs', 'billing/specs/references', 'billing/tasks', 'billing/tasks/TASK-010', 'billing/ledger', 'billing/ledger/events', 'billing/ledger/webhooks', 'billing/pulse',
  ];
  for (const hash of hashes) {
    await page.evaluate((h) => { location.hash = `#/${h}`; }, hash);
    await page.waitForTimeout(250);
    // innerText is what a person sees: closed sections and closed popovers are not in it.
    const text = await page.locator('main > div:not([inert])').innerText();
    expect(text.length, hash).toBeGreaterThan(40);
    expect(text.replace(/hooks\.example\.org\S*/g, '').match(jargon)?.[0], hash).toBeUndefined();
  }
});

test('a question is answered in one step, and an empty answer is not sent', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-009');
  await live(page);
  await page.getByRole('button', { name: 'Answer the question' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Answer and send back' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Write your answer first');
  await dialog.getByLabel('Your answer').fill('Show the first result again.');
  await dialog.getByRole('button', { name: 'Answer and send back' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'In progress' })).toBeVisible();
  const task = await page.evaluate(() => window.mock.store.taskBundle('billing', 'TASK-013'));
  expect([task.state, task.ambiguity_flag]).toEqual(['IN_PROGRESS', false]);
});

test('choices open as a bottom sheet on a phone and as a window on a desk', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await page.getByRole('button', { name: 'Make a decision' }).click();
  const dialog = page.getByRole('dialog');
  await page.waitForTimeout(300);
  const box = async () => (await dialog.boundingBox()) ?? { x: -1, y: -1, width: -1, height: -1 };
  const phone = await box();
  expect([phone.x, phone.width, phone.y + phone.height]).toEqual([0, 390, 844]);
  // The main button is in the lower third, where a thumb reaches it.
  expect((await dialog.getByRole('button', { name: 'Continue' }).boundingBox())?.y).toBeGreaterThan(844 * 2 / 3);
  await page.setViewportSize({ width: 1440, height: 900 });
  const desk = await box();
  expect(desk.x).toBeGreaterThan(300);
  expect(desk.y + desk.height).toBeLessThan(880);
});

test('a tap outside closes a sheet, but never throws away typed text', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  const open = page.getByRole('button', { name: 'Make a decision' });
  const dialog = page.getByRole('dialog');
  await open.click();
  await page.waitForTimeout(300);
  await page.mouse.click(195, 10);
  await expect(dialog).toHaveCount(0);
  await open.click();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByLabel('Comment').fill('Read it twice.');
  await page.waitForTimeout(300);
  await page.mouse.click(195, 10);
  await expect(dialog.getByLabel('Comment')).toHaveValue('Read it twice.');
});

test('at 200% text every navigation label is full size, whole and on screen', async ({ page }) => {
  await largeText(page);
  await signedIn(page, 'billing/attention');
  await live(page);
  const labels = page.getByRole('navigation', { name: 'Workspace' }).locator('.name');
  await expect(labels).toHaveText(['Review', 'Specs', 'Tasks', 'Records', 'Overview', 'Help']);
  const sizes = await labels.evaluateAll((els) => els.map((e) => {
    const box = e.getBoundingClientRect();
    const cell = (e.parentElement ?? e).getBoundingClientRect();
    return { font: parseFloat(getComputedStyle(e).fontSize), lines: Math.round(box.height / (parseFloat(getComputedStyle(e).fontSize) * 1.5)), inside: box.left >= cell.left && box.right <= cell.right && box.bottom <= innerHeight };
  }));
  // 12px at normal size, so 24px here.
  expect(sizes).toEqual(sizes.map(() => ({ font: 24, lines: 1, inside: true })));
});

for (const [name, width, height] of [['phone', 390, 844], ['desk', 1440, 900]] as const) {
  test(`Overview does not move while it loads: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signedIn(page, 'billing/tasks');
    await live(page);
    await set(page, { latency: 700 });
    await page.evaluate(() => {
      const seen: { total: number } = { total: 0 };
      Object.assign(window, { shift: seen });
      location.hash = '#/billing/pulse';
      // Page scrolling and input are not involved, so every entry is the page's own doing.
      new PerformanceObserver((list) => list.getEntries().forEach((e) => { seen.total += (e as PerformanceEntry & { value: number }).value; })).observe({ type: 'layout-shift' });
    });
    const panels = page.locator('[data-pane="billing/pulse"] section.panel');
    await expect(panels).toHaveCount(2);
    await page.waitForTimeout(350);
    const measure = () => panels.evaluateAll((els) => els.flatMap((e) => [e.getBoundingClientRect().top, e.getBoundingClientRect().height].map(Math.round)));
    const before = await measure();
    await expect(page.getByRole('link', { name: 'Review 8 items' })).toBeVisible({ timeout: 8000 });
    await expect(panels.nth(1).getByRole('heading', { level: 4 })).toHaveText('Sign off refund letters');
    await live(page);
    const after = await measure();
    after.forEach((h, i) => expect(Math.abs(h - (before[i] ?? 0)), `panel ${Math.floor(i / 2)} ${i % 2 ? 'height' : 'top'}: ${before[i]} to ${h}`).toBeLessThanOrEqual(2));
    expect(await page.evaluate(() => (window as unknown as { shift: { total: number } }).shift.total)).toBeLessThan(0.01);
  });
}

test('a phone on its side has a side rail, a visible action and no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  const nav = await page.getByRole('navigation', { name: 'Workspace' }).boundingBox();
  expect([nav?.x, (nav?.width ?? 999) < 100]).toEqual([0, true]);
  const action = page.getByRole('button', { name: 'Make a decision' });
  await expect(action).toBeInViewport({ ratio: 1 });
  await action.click();
  await page.waitForTimeout(300);
  await expect(page.getByRole('button', { name: 'Continue' })).toBeInViewport({ ratio: 1 });
  for (const hash of ['billing/attention', 'billing/specs', 'billing/tasks', 'billing/ledger', 'billing/ledger/webhooks', 'billing/pulse']) {
    await page.goto(`/?${FAST}#/${hash}`);
    await live(page);
    expect(await page.locator('.pane').evaluateAll((els) => els.some((e) => e.scrollWidth > e.clientWidth)), hash).toBe(false);
  }
});

test('the bar with the main action never hides the end of the page or a focused row', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await expect(page.getByRole('button', { name: 'Start 1 task' })).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(250);
  await row(page, 'TASK-020').focus();
  await page.waitForTimeout(100);
  const clear = async () => page.evaluate(() => {
    const bar = document.querySelector('.action-bar')?.getBoundingClientRect();
    const last = document.querySelector('[data-row="TASK-020"]')?.getBoundingClientRect();
    return bar && last ? last.bottom <= bar.top : null;
  });
  expect(await clear()).toBe(true);
  await page.locator('[data-pane="billing/tasks"]').evaluate((e) => { e.scrollTop = e.scrollHeight; });
  expect(await clear()).toBe(true);
});

test('the bar with the main action is at the bottom edge when the list is short', async ({ page }) => {
  await signedIn(page, 'billing/tasks?state=READY');
  await live(page);
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await expect.poll(() => page.evaluate(() => {
    const bar = document.querySelector('.action-bar')?.getBoundingClientRect();
    const nav = document.querySelector('nav')?.getBoundingClientRect();
    return bar && nav ? Math.abs(Math.round(nav.top - bar.bottom)) : null;
  })).toBeLessThanOrEqual(1);
});

test('without a token, the list is saved on the device and shown when offline', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('deliver.guide', 'seen'));
  await page.goto(`/?${FAST}&auth=0#/billing/attention`);
  await live(page);
  await page.waitForTimeout(400);
  await set(page, { offline: true });
  await page.reload();
  await expect(page.getByText('This list was saved on this device')).toBeVisible();
  await expect(page.getByText('Stop refunds over the limit')).toBeVisible();
});

test('searching the word list puts the word itself first', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await page.getByRole('button', { name: 'Help' }).click();
  await page.getByLabel('Search words').fill('receipt');
  await expect(page.locator('dialog dt').first()).toHaveText('Receipt');
});
