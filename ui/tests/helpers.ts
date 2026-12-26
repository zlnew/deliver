import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Controls } from '../src/mock/controls.svelte.ts';

export const FAST = 'latency=0';
export async function signedIn(page: Page, hash: string, query = FAST): Promise<void> {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      sessionStorage.setItem('novalit.token', 'demo');
    }
  });
  await page.goto(`/?${query}#/${hash}`);
}
/** Nothing on screen says that all is well, so the tests ask the page itself. */
export const live = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
export const set = (page: Page, change: Partial<Pick<Controls, 'latency' | 'offline' | 'failNext' | 'next401' | 'writeFault'>>) =>
  page.evaluate((c) => void Object.assign(window.mock.controls, c), change);
export const token = (page: Page) => page.evaluate(() => sessionStorage.getItem('novalit.token'));
export const heading = (page: Page) => page.locator('main h1');
export const galaxy = (page: Page) => page.getByRole('combobox', { name: 'Galaxy, your project' });
/** The word about the connection. A healthy one has none. */
export const word = (page: Page) => page.getByRole('banner').locator('.word');
export const help = (page: Page) => page.getByRole('button', { name: 'What the light means' });
export const menu = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
/** The four pages: address, name in the menu, title. */
export const PAGES = [['now', 'Sky', 'Before the first star'], ['plans', 'Stars', 'Stars'], ['records', 'Horizon', 'Event horizon'], ['beacons', 'Beacons', 'Beacons']] as const;

/** The pages of the project that has data: address and title. */
export const FULL = [
  ['now', '5 of 12 planets are lit'], ['plans', 'Stars'], ['plan/SPEC-002', 'Monthly totals in a blink'], ['plan/SPEC-004', 'Take your expenses with you'], ['task/TASK-004', 'Show totals while they load'],
  ['task/TASK-005', 'Make it fast on an old phone'], ['task/TASK-003', 'Count each month once'], ['records/GRT-001', 'Event horizon'], ['beacons', 'Beacons'],
] as const;
export const main = (page: Page) => page.locator('main');
export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
/** The one button of a decision. All choices come after it. */
export const FATE = /^(Decide its fate|Say what you see)$/;
/** Opens the window with all that can be decided. */
export async function choose(page: Page): Promise<void> {
  await button(page, FATE).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}
/** The yes of a decision, from the page: the button, and then the hold. */
export async function yes(page: Page, name: string | RegExp): Promise<void> {
  await choose(page);
  await hold(page, name);
}
/** Presses as long as a yes needs. */
export async function hold(page: Page, name: string | RegExp): Promise<void> {
  const at = button(page, name);
  await expect(at).toBeEnabled();
  await at.hover();
  await page.mouse.down();
  await page.waitForTimeout(950);
  await page.mouse.up();
}
export const says = (page: Page) => page.locator('.toast');
/** The changed plan of TASK-004 is approved by somebody else: the task stops. */
export const drift = (page: Page) => page.evaluate(() => {
  const { store } = window.mock;
  const old = store.spec('expenses', 'SPEC-002');
  store.draft('expenses', {
    title: old.title, by: 'worker-b', content: old.content,
    reqs: old.reqs.map((r) => ({ name: r.lineage_id.split('/')[1]!, title: r.title, body: r.body, checks: r.criteria.map((c) => ({ name: c.lineage_id.split('/')[2]!, kind: c.kind, text: c.description.replace('and you like it', 'and it feels calm') })) })),
  }, 'SPEC-002');
  store.approve('expenses', 'SPEC-002', 2);
});
