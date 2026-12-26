import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, live, set, signedIn } from './helpers.ts';
import { AXE } from './node.mjs';

/** The window that shows what somebody saw. With real answers: tests/server/light.spec.ts. */
const open = async (page: Page, task: string): Promise<void> => {
  await signedIn(page, `expenses/task/${task}`);
  await live(page);
};
const violations = (page: Page) => page.evaluate(async () => (await (window as unknown as { axe: { run(root: Document): Promise<{ violations: { id: string }[] }> } }).axe.run(document)).violations.map((v) => v.id));
const wide = (page: Page) => page.evaluate(() => [document.documentElement, document.querySelector('dialog')!].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.tagName));

test.describe('AC-138', () => {
  // axe is put into the page as a script, which the policy forbids.
  test.use({ bypassCSP: true });
  for (const [width, height] of [[360, 740], [768, 1024], [1440, 900]] as const) for (const [kind, task, name, title] of [
    ['a text', 'TASK-001', /^See the light: Three/, 'The light'], ['a picture', 'TASK-002', /^See the light/, 'The light'], ['a shadow', 'TASK-005', /^See the shadow/, 'The shadow'], ['no light', 'TASK-003', /^Only words/, 'No light was kept'],
  ] as const) test(`${kind} at ${width}, with the keyboard alone`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, task);
    const link = button(page, name).first();
    await link.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog.getByRole('heading')).toBeFocused();
    if (kind !== 'no light') await expect(dialog.locator('pre, img')).toBeVisible();
    if (kind === 'a text') {
      // Somebody without a mouse can scroll it.
      await page.keyboard.press('Tab');
      await expect(dialog.locator('pre')).toBeFocused();
    }
    expect(await wide(page)).toEqual([]);
    await page.addScriptTag({ path: AXE });
    expect(await violations(page)).toEqual([]);
    const back = dialog.getByRole('button', { name: 'Turn back' });
    await back.focus();
    await expect(back).toBeInViewport({ ratio: .99 });
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});
test('light that did not come through can be asked for again', async ({ page }) => {
  await open(page, 'TASK-005');
  await set(page, { failNext: true });
  await button(page, /^See the shadow/).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('This light did not reach you.');
  await page.getByRole('dialog').getByRole('button', { name: 'Look again' }).click();
  await expect(page.getByRole('group', { name: 'What was seen' })).toContainText('totals.jpg');
});
