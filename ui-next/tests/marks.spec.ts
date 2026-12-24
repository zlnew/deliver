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
async function open(page: Page, text?: string, name?: string, summary?: string, timeout = 5000): Promise<void> {
  await signedIn(page, 'billing/attention');
  await live(page);
  await handIn(page, text, name, summary);
  await page.evaluate(() => { location.hash = '#/billing/attention/ATN-003'; });
  await expect(file(page)).toContainText('Last changed', { timeout });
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
  await expect(file(page).locator('figure')).toContainText('This part has 1 hidden character that changes the reading direction, in line 2. It also has 1 other hidden character and 1 letter from another alphabet, in lines 5 and 8.');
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
  await expect(dock(page)).toContainText('The first 200 lines have 1 hidden character that changes the reading direction, in line 2. They also have 1 other hidden character and 1 letter from another alphabet. All are marked in the text.');
  await file(page).getByRole('button', { name: 'Show the first 200 lines' }).click();
  await expect(dock(page)).toContainText('Only the first 200 of 400 lines are shown.');
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(file(page).locator('pre .line')).toHaveCount(400);
  await expect(dock(page)).not.toContainText('lines are shown');
  await expect(dock(page)).toContainText('This file has 1 hidden character that changes the reading direction, in line 2. It also has 2 other hidden characters and 1 letter from another alphabet. All are marked in the text.');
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
  await expect(dialog.locator('footer')).toContainText('1 other hidden character and 1 letter from another alphabet');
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

/** Answers in the hands of the test. The whole text is read when `letGo` is called, and is another one
 *  by then. From then on every read waits until `answer` is called, or fails at once. */
type Held = Window & { letGo: () => void; answer: () => void; asked: number };
const readsNow = (page: Page, then: 'waits' | 'fails') => page.evaluate((after) => {
  const w = window as unknown as Held;
  w.asked = 0;
  const { controls } = window.mock;
  const answer = after === 'waits' ? new Promise<void>((done) => { w.answer = () => { controls.gate = null; done(); }; }) : Promise.reject(new Error('The server failed.'));
  answer.catch(() => undefined);
  // Counts the reads that came this far.
  controls.gate = { then: (...on: Parameters<typeof answer.then>) => { w.asked += 1; return answer.then(...on); } } as unknown as Promise<void>;
}, then);
const changeUnderneath = async (page: Page, then: 'waits' | 'fails') => {
  await page.evaluate(() => {
    const { store } = window.mock;
    const w = window as unknown as Held & { go: Promise<void> };
    const read = store.wholeFile.bind(store);
    const held = new Promise<void>((done) => { w.letGo = done; });
    store.wholeFile = async (...at) => {
      await held;
      store.wholeFile = read;
      return read(...at);
    };
  });
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  return async () => {
    await page.evaluate(() => window.mock.store.spoilFile('billing', 'TASK-003', 'rule 300', 'RULE 300'));
    await readsNow(page, then);
    await call(page, 'letGo');
  };
};
const call = (page: Page, what: 'letGo' | 'answer') => page.evaluate((name) => (window as unknown as Held)[name](), what);
/** The review was asked for again: `n` reads came to the server, and what they changed is on the screen. */
const readAgain = async (page: Page, n = 1) => {
  await expect.poll(() => page.evaluate(() => (window as unknown as Held).asked)).toBeGreaterThanOrEqual(n);
  await page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())); }));
};
const decide = (page: Page) => dock(page).getByRole('button', { name: 'Make a decision' });

test('a changed copy stops the decision at once, also while the review is still being read again', async ({ page }) => {
  await open(page);
  const change = await changeUnderneath(page, 'waits');
  await expect(decide(page)).toBeEnabled();
  await change();
  await expect(dock(page)).toContainText('You cannot decide yet. The file changed while it was loading.');
  await expect(decide(page)).toBeDisabled();
  await expect(file(page)).not.toContainText('Fingerprint matches the file shown');
  await readAgain(page);
  await expect(decide(page)).toBeDisabled();
  await call(page, 'answer');
  await expect(dock(page)).toContainText('You cannot approve this. The file shown is not the one that was handed in.');
});
test('a changed copy keeps the decision stopped when the review cannot be read again, until it can', async ({ page }) => {
  await open(page);
  await (await changeUnderneath(page, 'fails'))();
  await expect(dock(page)).toContainText('You cannot decide yet.');
  await readAgain(page);
  // The connection is live, where a page that is out of date can be decided on. Only the changed copy stops it.
  await expect(page.getByRole('button', { name: /^Out of date/ })).toBeVisible();
  await expect(decide(page)).toBeDisabled();
  // Trying again while the server still fails changes nothing.
  const asked = await page.evaluate(() => (window as unknown as Held).asked);
  await file(page).getByRole('button', { name: 'Load it again' }).click();
  await readAgain(page, asked + 1);
  await expect(decide(page)).toBeDisabled();
  // The copy is right again, and only a new comparison may say so.
  await page.evaluate(() => { window.mock.store.spoilFile('billing', 'TASK-003', 'RULE 300', 'rule 300'); window.mock.controls.gate = null; });
  await expect(decide(page)).toBeDisabled();
  await file(page).getByRole('button', { name: 'Load it again' }).click();
  await expect(decide(page)).toBeEnabled();
  await expect(file(page)).toContainText('Fingerprint matches the file shown');
});
/** Nothing can be decided here: not approved, not sent back. The only way is to look again. */
const allStopped = async (page: Page) => {
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText('The file changed while you were deciding. So this decision cannot be saved.');
  await expect(dialog.locator('footer').getByRole('button')).toHaveText(['Review it again']);
};
const stateOf = (page: Page) => page.evaluate(() => window.mock.store.project('billing').tasks.find((t) => t.task_key === 'TASK-003')?.state);
for (const then of ['waits', 'fails'] as const) {
  test(`a changed copy stops an open decision at once, when the new answer ${then}`, async ({ page }) => {
    await open(page);
    const change = await changeUnderneath(page, then);
    const dialog = await toApprove(page);
    await dialog.getByRole('textbox').fill('Looks fine');
    await change();
    await allStopped(page);
    await readAgain(page);
    await allStopped(page);
    await dialog.getByRole('button', { name: 'Review it again' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(decide(page)).toBeDisabled();
    expect(await stateOf(page)).toBe('NEEDS_ATTENTION');
  });
  test(`the server refuses the copy first and then the whole file is another one: every decision stops, when the new answer ${then}`, async ({ page }) => {
    await open(page);
    const change = await changeUnderneath(page, then);
    const dialog = await toApprove(page);
    // Approving finds the broken copy. The review cannot be read again after it.
    await page.evaluate(() => window.mock.store.spoilFile('billing', 'TASK-003', 'rule 301', 'RULE 301'));
    await readsNow(page, then);
    await dialog.getByRole('button', { name: 'Approve and finish' }).click();
    await expect(dialog.getByRole('alert')).toContainText('You cannot approve this.');
    await expect(dialog.getByRole('button', { name: 'Ask for changes' })).toBeVisible();
    await change();
    await allStopped(page);
    await readAgain(page);
    await allStopped(page);
  });
  test(`the whole file is another one while the approval is on its way, which is then refused: every decision stops, when the new answer ${then}`, async ({ page }) => {
    await open(page);
    const change = await changeUnderneath(page, then);
    const dialog = await toApprove(page);
    await holdWrites(page);
    await dialog.getByRole('button', { name: 'Approve and finish' }).click();
    await change();
    await expect(dialog.getByRole('alert')).toContainText('The file changed while you were deciding.');
    await letWrites(page);
    await expect(dialog.getByRole('button', { name: 'Review it again' })).toBeEnabled();
    await allStopped(page);
    await readAgain(page);
    await allStopped(page);
    expect(await stateOf(page)).toBe('NEEDS_ATTENTION');
  });
}
test('a comparison that finds the broken copy opens the way to ask for changes again', async ({ page }) => {
  await open(page);
  const change = await changeUnderneath(page, 'waits');
  const dialog = await toApprove(page);
  await change();
  await allStopped(page);
  await readAgain(page);
  await call(page, 'answer');
  await expect(dialog.getByRole('alert')).toContainText('You cannot approve this.');
  await dialog.getByRole('button', { name: 'Ask for changes' }).click();
  await expect(dialog.getByRole('button', { name: 'Approve and finish' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Ask for changes' })).toBeEnabled();
});
const holdWrites = (page: Page) => page.evaluate(() => { window.mock.controls.writeGate = new Promise((done) => { (window as unknown as { write: () => void }).write = done; }); });
const letWrites = (page: Page) => page.evaluate(() => (window as unknown as { write: () => void }).write());
test('while a decision is being saved, nothing leads away from it', async ({ page }) => {
  await open(page);
  const dialog = await toApprove(page);
  await set(page, { writeFault: 'conflict' });
  await holdWrites(page);
  await dialog.getByRole('button', { name: 'Approve and finish' }).click();
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'See all lines' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'See all lines' }).evaluate((b: HTMLButtonElement) => b.click());
  await letWrites(page);
  await expect(dialog.getByRole('alert')).toContainText('Someone changed this first.');
  await expect(dialog.getByRole('button', { name: 'See all lines' })).toBeEnabled();
});

const pre = (page: Page) => file(page).locator('pre');
const pager = (page: Page) => file(page).locator('.pager');
const textOf = (page: Page) => pre(page).evaluate((e) => e.textContent);
test('no number of harmless marks can hide one that changes the reading direction', async ({ page }) => {
  const text = `${'a\u200b'.repeat(6000)}\n${'a\u200b\n'.repeat(1200)}pay \u202E321\u202C euro\n`;
  await open(page, text);
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  await expect(dock(page)).toContainText('This file has 2 hidden characters that change the reading direction, in line 1,202. It also has 7,200 other hidden characters. All are marked in the text.');
  await expect(file(page).locator('figure')).toContainText('This text has 2 hidden characters that change the reading direction, in line 1,202. It also has 7,200 other hidden characters, in lines 1, 2, 3 and 1,198 more.');
  await pager(page).getByRole('textbox', { name: 'Go to line' }).fill('1202');
  await page.keyboard.press('Enter');
  const line = pre(page).locator('.line.at');
  await expect(line).toBeFocused();
  await expect(line).toBeInViewport();
  await expect(line.getByRole('img', { name: TURNS })).toHaveCount(2);
  await expect(line.getByRole('img', { name: TURNS }).first()).toBeInViewport();
  // The digits stand in the order of the file: nothing turned them.
  const lefts = await line.evaluate((e) => {
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const node = walk.currentNode as Text;
      if (node.data !== '321') continue;
      return [0, 1, 2].map((i) => { const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1); return range.getBoundingClientRect().left; });
    }
    return [];
  });
  expect(lefts).toHaveLength(3);
  expect(lefts).toEqual([...lefts].sort((x, y) => x - y));
});
test('a long file is shown page by page: each line can be reached, and the words say where', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const text = Array.from({ length: 1234 }, (_, i) => `row ${i + 1}\n`).join('');
  await open(page, text);
  await dock(page).getByRole('button', { name: 'See all lines' }).click();
  const where = pager(page).getByRole('status');
  await expect(where).toHaveText('Lines 1 to 500 of 1,234');
  await expect(pre(page).locator('.line')).toHaveCount(500);
  await expect(dock(page)).toContainText('Only the first 500 of 1,234 lines are shown.');
  const next = pager(page).getByRole('button', { name: 'Next' });
  const previous = pager(page).getByRole('button', { name: 'Previous' });
  await expect(previous).toBeDisabled();
  let all = await textOf(page);
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(where).toHaveText('Lines 501 to 1,000 of 1,234');
  await expect(dock(page)).toContainText('Only lines 501 to 1,000 of 1,234 are shown.');
  await expect(next).toBeFocused();
  all += await textOf(page);
  // The number beside the line is the number in the file.
  expect(await pre(page).evaluate((e) => getComputedStyle(e).counterReset)).toBe('line 500');
  await page.keyboard.press('Enter');
  await expect(where).toHaveText('Lines 1,001 to 1,234 of 1,234');
  // The button that ended keeps nobody waiting: the focus is on the one that still works.
  await expect(next).toBeDisabled();
  await expect(previous).toBeFocused();
  all += await textOf(page);
  expect(all).toBe(text);
  await file(page).getByRole('button', { name: 'Copy the file' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  const go = pager(page).getByRole('textbox', { name: 'Go to line' });
  await go.fill('733');
  await pager(page).getByRole('button', { name: 'Go', exact: true }).click();
  await expect(where).toHaveText('Lines 501 to 1,000 of 1,234. You are at line 733.');
  await expect(pre(page).locator('.line.at')).toHaveText('row 733\n');
  await expect(pre(page).locator('.line.at')).toBeFocused();
  await go.fill('5000');
  await page.keyboard.press('Enter');
  await expect(pager(page).getByRole('alert')).toHaveText('Write a number from 1 to 1,234.');
  await expect(go).toHaveAttribute('aria-invalid', 'true');
  // From the decision the way back does not lose the place.
  const dialog = await toApprove(page);
  await expect(dialog.locator('footer')).toContainText('Only lines 501 to 1,000 of 1,234 are shown.');
  await dialog.getByRole('button', { name: 'See the other lines' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(where).toContainText('Lines 501 to 1,000 of 1,234');
  await file(page).getByRole('button', { name: 'Show fewer lines' }).click();
  await expect(dock(page)).toContainText('Only the first 12 of 1,234 lines are shown.');
  await expect(pager(page)).toHaveCount(0);
});
const MAX = 256 * 1024;
for (const [name, text, first, count] of [
  ['only line breaks', '\n'.repeat(MAX), 'Lines 1 to 500 of 262,144', 500],
  ['one letter in each line', 'a\n'.repeat(MAX / 2), 'Lines 1 to 500 of 131,072', 500],
  ['one line', 'ab '.repeat(MAX / 3), 'Line 1 of 1, part 1 of 14', 1],
  ['one line, every other character hidden', 'a\u0001'.repeat(MAX / 2), 'Line 1 of 1, part 1 of 14', 1],
  ['one line, every other character turns the direction', 'a\u202e'.repeat(MAX / 4), 'Line 1 of 1, part 1 of 7', 1],
] as const) test(`a file of the largest size is drawn in small pages: ${name}`, async ({ page }) => {
  // About a second alone, more when many tests run at once. The speed itself is in the README.
  await open(page, text, undefined, undefined, 20_000);
  const all = dock(page).getByRole('button', { name: 'See all lines' });
  if (count > 1) await all.click();
  await expect(pager(page).getByRole('status')).toHaveText(first);
  await expect(pre(page).locator('.line')).toHaveCount(count);
  expect(await page.locator('*').count()).toBeLessThan(25_000);
  await expect(dock(page)).toContainText(count > 1 ? 'Only the first 500 of' : /Only part 1 of \d+ of line 1 is shown\./);
  // The last page is as near as the first.
  if (count > 1) {
    await pager(page).getByRole('textbox', { name: 'Go to line' }).fill(String(text.split('\n').length - 1));
    await page.keyboard.press('Enter');
    await expect(pager(page).getByRole('button', { name: 'Next' })).toBeDisabled();
    await expect(pre(page).locator('.line.at')).toBeFocused();
  } else {
    await pager(page).getByRole('button', { name: 'Next' }).click();
    await expect(pager(page).getByRole('status')).toContainText('part 2 of');
  }
});
test('a very long file keeps its colours, because only a page of it is drawn', async ({ page }) => {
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
  await expect(file(page).locator('pre .line')).toHaveCount(500);
  await expect(coloured).toHaveCount(500);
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
  await expect(viewer).toContainText(/This text has 1 hidden character that changes the reading direction.*1 other hidden character and 1 letter from another alphabet/);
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
test('a long word of two alphabets never makes the page wider than a phone, and stays marked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const word = `${'a'.repeat(101)}${'\u0430'.repeat(100)}`;
  // A name of more than 120 characters is shown shortened, so this one is as long as can be.
  await open(page, `one ${word} two\n`, `${'a'.repeat(56)}${'\u0430'.repeat(55)}.txt`, `I wrote ${word}.`);
  const sideways = () => page.evaluate(() => [...document.querySelectorAll('.pane, .app, dialog, dialog .body')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName));
  /** All of the word is inside the page, in more than one line, and has its frame. */
  const wraps = async (mark: Locator) => {
    await expect(mark).toHaveAccessibleName(/^The letters “\u0430+…” are from another alphabet: Cyrillic$/);
    const box = (await mark.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.height).toBeGreaterThan(30);
    expect(await mark.evaluate((e) => [getComputedStyle(e).borderTopStyle, getComputedStyle(e).borderTopWidth])).toEqual(['dashed', '1px']);
  };
  const row = (name: string) => file(page).locator('dl > div').filter({ hasText: name }).first();
  await wraps(file(page).locator('.said').getByRole('img'));
  await wraps(row('File name').getByRole('img'));
  await wraps(row('Stored at').getByRole('img'));
  expect(await sideways()).toEqual([]);
  // In the text of the file a line stays one line, and scrolls inside its box.
  expect((await marks(page).first().boundingBox())!.height).toBeLessThan(30);
  const dialog = await toApprove(page);
  await wraps(dialog.getByRole('img', { name: /^The letters/ }));
  expect(await sideways()).toEqual([]);
});
/** Everything that moves has arrived. Something that moves for ever does not count. */
const still = (page: Page) => expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState !== 'finished' && a.effect?.getComputedTiming().endTime !== Infinity).length)).toBe(0);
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
    await still(page);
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
    await still(page);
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
