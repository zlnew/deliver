import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { heading, live, main, signedIn } from './helpers.ts';

/** One planet, one line, on real cases. What the line says in each case is in `unit/brief.spec.ts`. */
const planet = (page: Page, name: string) => main(page).locator('details.planet').filter({ hasText: name });
const line = (page: Page, name: string) => planet(page, name).locator('summary');
const open = async (page: Page, hash: string): Promise<void> => {
  await signedIn(page, `expenses/${hash}`);
  await live(page);
};
const HALF = 'A shared bill counts once';
const NAMES = 'You see who owes you';

test('the line follows the work: on the ground, launched, failed, called off, rejected, and trusted without proof', async ({ page }) => {
  await open(page, 'plan/SPEC-003');
  await expect(line(page, HALF)).toHaveText(/Dark: the probe is still on the ground/);
  await page.evaluate(() => { window.mock.store.launch('expenses', 'TASK-007', 'worker-a', 'x'); });
  await expect(line(page, HALF)).toHaveText(/Dark: no signal yet/);
  await page.evaluate(() => { window.mock.store.show('expenses', 'TASK-007', 0, false, 'test script', 'It adds 60.'); });
  await expect(line(page, HALF)).toHaveText(/Eclipsed: It adds 60\./);
  await expect(line(page, NAMES)).toHaveText(/Dark: no signal yet/);
  // What was called off says nothing any more, and nobody is out for this planet.
  await page.evaluate(() => { window.mock.store.cancel('expenses', 'TASK-007', 'Late.'); });
  await expect(line(page, HALF)).toHaveText(/Dark: no probe is out for it/);
  await line(page, HALF).click();
  await expect(planet(page, HALF).locator('.from')).toHaveText('No probe is out for it');
  await page.evaluate(() => {
    const { store } = window.mock;
    const key = store.plan('expenses', 'SPEC-003', 'Trust me', '', ['half', 'names']);
    store.launch('expenses', key, 'worker-a', 'x');
    store.accept('expenses', key, 'I saw it.');
  });
  await expect(line(page, HALF)).toHaveText(/Dark: its probe crossed in the dark, without this light/);
  await expect(planet(page, HALF)).toContainText('Crossed in the dark, without this signal: Trust me');
  await expect(main(page)).toContainText('A dark star, 0 of 2 planets lit.');
});
test('a very long result stays short in the line and is whole inside, and words from an agent stay text', async ({ page }) => {
  await open(page, 'plan/SPEC-003');
  const long = `<b>Bold</b> ${'every debt was looked at once more and '.repeat(45)}THE END`;
  await page.evaluate((text) => { const { store } = window.mock; store.launch('expenses', 'TASK-007', 'worker-a', 'x'); store.show('expenses', 'TASK-007', 0, false, 'test script', text); }, long);
  await expect(line(page, HALF)).toContainText('Eclipsed: <b>Bold</b> every debt');
  expect((await line(page, HALF).boundingBox())!.height).toBeLessThan(180);
  await line(page, HALF).click();
  await expect(planet(page, HALF).locator('.from')).toContainText('THE END');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(main(page).locator('.planet summary small b')).toHaveCount(0);
});
test('an address with a planet opens it, also when it is changed on the page, and only that one', async ({ page }) => {
  const key = 'expenses/plan/SPEC-002';
  await open(page, 'plan/SPEC-002');
  await expect(main(page).locator('details.planet[open]')).toHaveCount(0);
  const [first, last] = await page.evaluate(() => { const { reqs } = window.mock.store.spec('expenses', 'SPEC-002'); return [reqs[0]!.req_key, reqs.at(-1)!.req_key]; });
  await signedIn(page, `${key}/${last}`);
  await page.reload();
  await live(page);
  await expect(heading(page)).toHaveText('Monthly totals in a blink');
  await expect(main(page).locator(`#${last}`)).toHaveAttribute('open', '');
  await expect(main(page).locator(`#${last}`)).toBeInViewport();
  await expect(main(page).locator('details.planet[open]')).toHaveCount(1);
  await page.evaluate(([k, to]) => { location.hash = `#/${k}/${to}`; }, [key, first] as const);
  await expect(main(page).locator(`#${first}`)).toHaveAttribute('open', '');
  await expect(main(page).locator(`#${first}`)).toBeInViewport();
});
