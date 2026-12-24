import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { handIn } from './handin.ts';
import { live, set, signedIn } from './helpers.ts';
import { AXE, LOOKS_DIFFERENT } from './node.mjs';

/** Text that looks different from what a program reads, and lines that are not shown. */
const here = (page: Page) => page.locator('main > div:not([inert])');
const file = (page: Page) => here(page).locator('.file');
const dock = (page: Page) => here(page).locator('.ticket footer');
const marks = (page: Page) => file(page).locator('pre').getByRole('img');
const HIDDEN = 'Hidden character';
const TURNS = 'Hidden character that changes the reading direction';
const LETTER = 'The letter “\u0430” is from another alphabet: Cyrillic';

/** ATN-003 with this file instead of its own. */
async function open(page: Page, text?: string, name?: string, summary?: string): Promise<void> {
  await signedIn(page, 'billing/attention');
  await live(page);
  await handIn(page, text, name, summary);
  await page.evaluate(() => { location.hash = '#/billing/attention/ATN-003'; });
  await expect(file(page)).toContainText('Last changed');
}
const toApprove = async (page: Page) => {
  await dock(page).getByRole('button', { name: 'Make a decision' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('button', { name: 'Approve and finish' })).toBeVisible();
  return dialog;
};

test('hidden characters and a letter from another alphabet are visible, named and explained', async ({ page }) => {
  await open(page);
  await expect(marks(page)).toHaveCount(3);
  for (const [i, name] of [TURNS, HIDDEN, LETTER].entries()) {
    const mark = marks(page).nth(i);
    await expect(mark).toHaveAccessibleName(name);
    await expect(mark).toHaveAttribute('title', name);
    // Not a silent sign: it takes room and has words, or shows the letter itself.
    expect((await mark.boundingBox())!.width).toBeGreaterThan(i === 2 ? 5 : 25);
  }
  const words = await marks(page).evaluateAll((all) => all.map((e) => getComputedStyle(e, '::before').content));
  expect(words.slice(0, 2)).toEqual(['"direction"', '"hidden"']);
  await expect(file(page).locator('figure')).toContainText('This part has 2 hidden characters and 1 letter from another alphabet, in lines 2, 5 and 8.');
  // By touch and by keyboard, where no tooltip appears.
  const why = file(page).locator('figure').getByRole('button', { name: 'What is a hidden character?' });
  await why.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'What is a hidden character?' })).toBeVisible();
});
test('a screen reader meets each mark at its place in the line', async ({ page }) => {
  await open(page);
  const tree = await file(page).locator('pre').ariaSnapshot();
  const at = ['ask a person first', `img "${TURNS}"`, 'flah tsrif', 'approve', `img "${HIDDEN}"`, 'd by nobody', 'send it to the p', `img "${LETTER}"`, 'yee'].map((part) => tree.indexOf(part));
  expect(at.every((n) => n >= 0), tree).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});
test('the text of the file stays exact, and cannot turn anything around', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  const pre = file(page).locator('pre');
  expect(await pre.evaluate((e) => e.textContent)).toBe(LOOKS_DIFFERENT.split('\n').slice(0, 12).map((l) => `${l}\n`).join(''));
  // Every part of line 2 stands to the right of the part before it.
  const lefts = await pre.locator('.line').nth(1).evaluate((line) => {
    const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const xs: number[] = [];
    while (walk.nextNode()) {
      const node = walk.currentNode as Text;
      if (node.parentElement?.closest('[role=img]')) continue;
      for (let i = 0; i < node.length; i += 1) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const { left, width } = range.getBoundingClientRect();
        if (width) xs.push(left);
      }
    }
    return xs;
  });
  expect(lefts.length).toBeGreaterThan(40);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  for (const line of await pre.locator('.line').all()) expect(await line.evaluate((e) => [getComputedStyle(e).unicodeBidi, getComputedStyle(e).direction])).toEqual(['isolate', 'ltr']);
  await file(page).getByRole('button', { name: 'Copy the part shown' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LOOKS_DIFFERENT.split('\n').slice(0, 200).map((l) => `${l}\n`).join(''));
});
test('the line beside the decision is true at every step, and leads to the whole file', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  await expect(dock(page)).toContainText('Only the first 12 of 400 lines are shown.');
  await expect(dock(page)).toContainText('The first 200 lines have 2 hidden characters and 1 letter from another alphabet. They are marked in the text.');
  await file(page).getByRole('button', { name: 'Show the first 200 lines' }).click();
  await expect(dock(page)).toContainText('Only the first 200 of 400 lines are shown.');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await expect(dock(page)).not.toContainText('lines are shown');
  await expect(dock(page)).toContainText('This file has 3 hidden characters and 1 letter from another alphabet. They are marked in the text.');
  await expect(marks(page)).toHaveCount(4);
  await expect(file(page).locator('figcaption')).toContainText('The file exactly as it was submitted');
  await expect(file(page).locator('figcaption')).toBeInViewport();
  await expect(file(page).locator('figcaption [tabindex="-1"]')).toBeFocused();
  await file(page).getByRole('button', { name: 'Copy the file' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LOOKS_DIFFERENT);
  await file(page).getByRole('button', { name: 'Show fewer lines' }).click();
  await expect(dock(page)).toContainText('Only the first 12 of 400 lines are shown.');
});
test('the same line is beside Approve, and leaving for the file keeps the comment', async ({ page }) => {
  await open(page);
  const dialog = await toApprove(page);
  await expect(dialog.locator('footer')).toContainText('Only the first 12 of 400 lines are shown.');
  await expect(dialog.locator('footer')).toContainText('2 hidden characters and 1 letter from another alphabet');
  await dialog.getByRole('textbox').fill('Looks fine');
  await dialog.getByRole('button', { name: 'See all lines' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await expect(file(page).locator('figcaption [tabindex="-1"]')).toBeFocused();
  await expect((await toApprove(page)).getByRole('textbox')).toHaveValue('Looks fine');
  await expect(page.getByRole('dialog').locator('footer')).not.toContainText('lines are shown');
});
test('a short, plain file says nothing', async ({ page }) => {
  await open(page, 'one\ntwo\n');
  await expect(file(page).locator('.line')).toHaveCount(2);
  await expect(marks(page)).toHaveCount(0);
  await expect(dock(page)).toHaveText(/^\s*Make a decision\s*$/);
});
test('a folded file of 40 lines says that only 12 are shown', async ({ page }) => {
  await open(page, Array.from({ length: 40 }, (_, i) => `row ${i + 1}\n`).join(''));
  await expect(dock(page)).toContainText('Only the first 12 of 40 lines are shown.');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('.line')).toHaveCount(40);
  await expect(dock(page)).not.toContainText('lines are shown');
});
test('when the whole file cannot be read, the part stays, the line stays true, and it can be tried again', async ({ page }) => {
  await open(page);
  await set(page, { failNext: true });
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).getByRole('alert')).toContainText('Could not load the whole file');
  await expect(file(page).locator('pre .line')).toHaveCount(200);
  await expect(dock(page)).toContainText('Only the first 200 of 400 lines are shown.');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await expect(file(page).getByRole('alert')).toHaveCount(0);
});
test('a stored copy that changes in between is not shown as the whole of this file', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.mock.store.spoilFile('billing', 'TASK-003', 'rule 300', 'RULE 300'));
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(dock(page)).toContainText('You cannot approve this.');
});
test('a hidden character beside a letter from another alphabet does not double the letter', async ({ page }) => {
  const text = 'pay the p\u0430\u034F\u0430yee\n';
  await open(page, text);
  expect(await file(page).locator('pre').evaluate((e) => e.textContent)).toBe(text);
  await expect(marks(page)).toHaveCount(3);
});

/** The whole text is read when `letGo` is called, and is another one by then. After that every answer waits, or fails. */
const changeUnderneath = (page: Page, then: 'waits' | 'fails') => page.evaluate((after) => {
  const { store, controls } = window.mock;
  const read = store.wholeFile.bind(store);
  const w = window as unknown as { letGo: () => void; answer: () => void };
  const held = new Promise<void>((done) => { w.letGo = done; });
  store.wholeFile = async (...at) => {
    await held;
    store.wholeFile = read;
    store.spoilFile('billing', 'TASK-003', 'rule 300', 'RULE 300');
    if (after === 'fails') controls.setScenario('failing');
    else controls.gate = new Promise((done) => { w.answer = () => { controls.gate = null; done(); }; });
    return read(...at);
  };
}, then);
const call = (page: Page, what: 'letGo' | 'answer') => page.evaluate((name) => (window as unknown as Record<string, () => void>)[name]!(), what);
const decide = (page: Page) => dock(page).getByRole('button', { name: 'Make a decision' });

test('a changed copy stops the decision at once, also while the review is still being read again', async ({ page }) => {
  await open(page);
  await changeUnderneath(page, 'waits');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(decide(page)).toBeEnabled();
  await call(page, 'letGo');
  await expect(dock(page)).toContainText('You cannot decide yet. The file changed while it was loading.');
  await expect(decide(page)).toBeDisabled();
  await expect(file(page)).not.toContainText('Fingerprint matches the file shown');
  await page.waitForTimeout(600);
  await expect(decide(page)).toBeDisabled();
  await call(page, 'answer');
  await expect(dock(page)).toContainText('You cannot approve this. The file shown is not the one that was handed in.');
});
test('a changed copy keeps the decision stopped when the review cannot be read again, until it can', async ({ page }) => {
  await open(page);
  await changeUnderneath(page, 'fails');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await call(page, 'letGo');
  await expect(dock(page)).toContainText('You cannot decide yet.');
  await page.waitForTimeout(600);
  // The connection is live, where a page that is out of date can be decided on. Only the changed copy stops it.
  await expect(page.getByRole('button', { name: /^Out of date/ })).toBeVisible();
  await expect(decide(page)).toBeDisabled();
  // Trying again while the server still fails changes nothing.
  await file(page).getByRole('button', { name: 'Load it again' }).click();
  await page.waitForTimeout(300);
  await expect(decide(page)).toBeDisabled();
  // The copy is right again, and only a new comparison may say so.
  await page.evaluate(() => { window.mock.store.spoilFile('billing', 'TASK-003', 'RULE 300', 'rule 300'); window.mock.controls.setScenario('normal'); });
  await expect(decide(page)).toBeDisabled();
  await file(page).getByRole('button', { name: 'Load it again' }).click();
  await expect(decide(page)).toBeEnabled();
  await expect(file(page)).toContainText('Fingerprint matches the file shown');
});
for (const then of ['waits', 'fails'] as const) test(`a changed copy stops an open decision at once, when the new answer ${then}`, async ({ page }) => {
  await open(page);
  await changeUnderneath(page, then);
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  const dialog = await toApprove(page);
  await dialog.getByRole('textbox').fill('Looks fine');
  await call(page, 'letGo');
  await expect(dialog.getByRole('alert')).toContainText('The file changed while you were deciding.');
  await expect(dialog.getByRole('button', { name: 'Approve and finish' })).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(dialog.getByRole('button', { name: 'Approve and finish' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Review it again' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(decide(page)).toBeDisabled();
  expect(await page.evaluate(() => window.mock.store.project('billing').tasks.find((t) => t.task_key === 'TASK-003')?.state)).toBe('NEEDS_ATTENTION');
});
test('while a decision is being saved, nothing leads away from it', async ({ page }) => {
  await open(page);
  const dialog = await toApprove(page);
  await set(page, { latency: 1500, writeFault: 'conflict' });
  await dialog.getByRole('button', { name: 'Approve and finish' }).click();
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'See all lines' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'See all lines' }).evaluate((b: HTMLButtonElement) => b.click());
  await expect(dialog.getByRole('alert')).toContainText('Someone changed this first.');
  await expect(dialog.getByRole('button', { name: 'See all lines' })).toBeEnabled();
});
test('with very many marks only the first are drawn, and both places say so', async ({ page }) => {
  // 12,000 places. Drawing all of a file of the largest size would stop the page for many seconds.
  const text = `${'a\u200b'.repeat(40)}\n`.repeat(300);
  await open(page, text);
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(300);
  await expect(marks(page)).toHaveCount(5000);
  await expect(dock(page)).toContainText('This file has 12,000 hidden characters. Only the first 5,000 places are marked in the text.');
  await expect(file(page).locator('figure')).toContainText('This text has 12,000 hidden characters, in lines 1, 2, 3 and 297 more. Only the first 5,000 places are marked.');
  expect(await file(page).locator('pre').evaluate((e, t) => e.textContent === t, text)).toBe(true);
  await expect((await toApprove(page)).locator('footer')).toContainText('Only the first 5,000 places are marked in the text.');
});
test('a very long file is shown without colours, so a phone can draw it', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-002');
  await live(page);
  const coloured = file(page).locator('pre .word');
  await expect(coloured.first()).toBeVisible();
  const rows = Array.from({ length: 1001 }, (_, i) => `const row${i} = 1;\n`).join('');
  await page.evaluate((text) => {
    const { store } = window.mock;
    store.bind(store.project('billing'), 'TASK-002', 'billing://artifacts/rows.ts', { text, media: 'text/typescript', summary: 'Rows.' });
    store.move(store.project('billing'), 'TASK-002', 'NEEDS_ATTENTION');
  }, rows);
  await expect(dock(page)).toContainText('Only the first 12 of 1,001 lines are shown.');
  await expect(coloured.first()).toBeVisible();
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(1001);
  await expect(coloured).toHaveCount(0);
});
test('another file starts folded again', async ({ page }) => {
  await open(page);
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await page.evaluate(() => { location.hash = '#/billing/attention/ATN-002'; });
  await expect(file(page)).toContainText('refund-limit-rule.ts');
  await expect(file(page).locator('pre .line')).toHaveCount(12);
});
test('the name, the address and the words of the agent are marked too, also beside Approve', async ({ page }) => {
  await open(page, 'one\n', 'p\u0430yee.txt', 'All \u202egood.');
  const row = (name: string) => file(page).locator('dl > div').filter({ hasText: name }).first();
  await expect(row('File name').getByRole('img', { name: LETTER })).toBeVisible();
  await expect(row('Stored at').getByRole('img', { name: LETTER })).toBeVisible();
  await expect(file(page).locator('.said').getByRole('img', { name: TURNS })).toBeVisible();
  await expect((await toApprove(page)).getByRole('img', { name: LETTER })).toBeVisible();
});
test('the exact record marks what the server returned, and still copies it exactly', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, 'one\n', 'rules.txt', 'All \u202egood\u200b, p\u0430yee.');
  await page.evaluate(() => { location.hash = '#/billing/ledger/events'; });
  await here(page).locator('details:has(.event) > summary').first().click();
  await here(page).getByText('Show exact record').first().click();
  const viewer = here(page).locator('figure');
  for (const name of [TURNS, HIDDEN, LETTER]) await expect(viewer.getByRole('img', { name, exact: true })).toBeVisible();
  await expect(viewer).toContainText('This text has 2 hidden characters and 1 letter from another alphabet');
  await viewer.getByRole('button', { name: 'Copy the exact record' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('"All \u202egood\u200b, p\u0430yee."');
});
test('a receipt and a task offer the whole file as well', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { location.hash = '#/billing/tasks/TASK-003'; });
  await here(page).locator('summary', { hasText: 'The submitted file' }).click();
  await file(page).getByRole('button', { name: 'Show the first 200 lines' }).click();
  await file(page).getByRole('button', { name: 'Show all 400 lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
});
for (const [name, width, height, scale] of [['200% text on a phone', 360, 740, '200%'], ['a phone on its side', 844, 390, '100%'], ['200% text on a phone on its side', 844, 390, '200%']] as const) {
  test(`the lines beside the decision never cover the file, the comment or Approve: ${name}`, async ({ page }) => {
    await page.addInitScript((size) => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = size; }), scale);
    await page.setViewportSize({ width, height });
    await open(page);
    /** Scrolled to, it is really there, with nothing over it. A line of the file can be wider than the page. */
    const free = (target: Locator) => target.evaluate((e) => {
      e.scrollIntoView({ block: 'center' });
      const box = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(box.left + Math.min(60, box.width / 2), box.top + box.height / 2));
    });
    for (const target of [file(page).locator('pre .line').nth(4), file(page).getByText('Kind', { exact: true }), dock(page).getByRole('button', { name: 'Make a decision' })]) expect(await free(target)).toBe(true);
    const dialog = await toApprove(page);
    await page.waitForTimeout(300);
    for (const target of [dialog.getByRole('textbox'), dialog.getByRole('button', { name: 'See all lines' }), dialog.getByRole('button', { name: 'Approve and finish' })]) {
      expect(await free(target)).toBe(true);
      await expect(target).toBeInViewport({ ratio: 1 });
    }
  });
}
for (const width of [390, 820, 1440]) test(`no accessibility violation and no sideways page at ${width}`, async ({ browser, baseURL }) => {
  // The checker is added to the page, which the strict policy would refuse.
  const context = await browser.newContext({ baseURL, bypassCSP: true, viewport: { width, height: 900 } });
  const page = await context.newPage();
  const check = async (state: string) => {
    await page.waitForTimeout(350);
    await page.addScriptTag({ path: AXE });
    const found = await page.evaluate(async () => (await (window as unknown as { axe: { run(d: Document): Promise<{ violations: { id: string }[] }> } }).axe.run(document)).violations.map((v) => v.id));
    expect(found, state).toEqual([]);
    expect(await page.evaluate(() => [...document.querySelectorAll('.pane, .app, dialog')].some((e) => e.scrollWidth > e.clientWidth + 1)), state).toBe(false);
  };
  await open(page, LOOKS_DIFFERENT, 'p\u0430yee.txt');
  await check('folded');
  await toApprove(page);
  await check('beside Approve');
  await page.getByRole('dialog').getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await check('all lines');
  await context.close();
});
