import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { live, signedIn } from './helpers.ts';

/** Text from somebody else, with a mark wherever it looks different from what a program reads. The name
 *  of a project in the address is such a text: anybody can send a link. */
const TURNS = 'Hidden character that changes the reading direction';
const HIDDEN = 'Hidden character';
const LETTER = 'The letter “\u0430” is from another alphabet: Cyrillic';
const text = (page: Page) => page.locator('main p').filter({ hasText: 'You looked for a galaxy called' });
async function open(page: Page, name: string): Promise<void> {
  await signedIn(page, `${encodeURIComponent(name)}/now`);
  await expect(text(page)).toBeVisible();
}

test('hidden characters and a letter from another alphabet are visible and named, each at its place', async ({ page }) => {
  await open(page, 'send\u202e it\u200b to the p\u0430yee');
  const marks = text(page).getByRole('img');
  await expect(marks).toHaveCount(3);
  for (const [i, name] of [TURNS, HIDDEN, LETTER].entries()) {
    const mark = marks.nth(i);
    await expect(mark).toHaveAccessibleName(name);
    await expect(mark).toHaveAttribute('title', name);
    // Not a silent sign: it takes room and has words, or shows the letter itself.
    expect((await mark.boundingBox())!.width).toBeGreaterThan(i === 2 ? 5 : 25);
  }
  expect((await marks.evaluateAll((all) => all.map((e) => getComputedStyle(e, '::before').content))).slice(0, 2)).toEqual(['"direction"', '"hidden"']);
  const tree = await text(page).ariaSnapshot();
  const at = ['send', `img "${TURNS}"`, ' it', `img "${HIDDEN}"`, 'to the p', `img "${LETTER}"`, 'yee'].map((part) => tree.indexOf(part));
  expect(at.every((n) => n >= 0), tree).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});
test('the text stays exact, and nothing in it can turn the words around it', async ({ page }) => {
  const name = 'a\u202eb\u2066c';
  await open(page, name);
  expect(await text(page).evaluate((e) => e.textContent)).toContain(`“${name}”`);
  // Read from left to right: what comes after the mark is to the right of it.
  const [mark, after] = await text(page).evaluate((e) => {
    const first = e.querySelector('[role=img]')!;
    const range = document.createRange();
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (walk.currentNode.textContent === 'b') range.selectNodeContents(walk.currentNode);
    return [first.getBoundingClientRect().right, range.getBoundingClientRect().left];
  });
  expect(after).toBeGreaterThanOrEqual(mark! - 1);
});
test('markup in the address stays text', async ({ page }) => {
  await open(page, '<img src=x onerror=alert(1)>');
  await expect(text(page)).toContainText('“<img src=x onerror=alert(1)>”');
  await expect(page.locator('main img')).toHaveCount(0);
});
test('a long word of two alphabets never makes the page wider than a phone', async ({ page }) => {
  await open(page, 'p\u0430'.repeat(150) + '\u0430'.repeat(200));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(text(page).getByRole('img').first()).toBeVisible();
});
test('an ordinary name has no marks', async ({ page }) => {
  await open(page, 'plain name');
  await expect(text(page).getByRole('img')).toHaveCount(0);
  await page.getByRole('link', { name: 'Fly to Payments' }).click();
  await live(page);
});
