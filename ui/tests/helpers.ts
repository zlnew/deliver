import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Controls } from '../src/mock/controls.svelte.ts';

export const FAST = 'latency=0';
export async function signedIn(page: Page, hash: string, query = FAST): Promise<void> {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      sessionStorage.setItem('deliver.token', 'demo');
    }
  });
  await page.goto(`/?${query}#/${hash}`);
}
/** Nothing on screen says that all is well, so the tests ask the page itself. */
export const live = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
export const set = (page: Page, change: Partial<Pick<Controls, 'latency' | 'offline' | 'failNext' | 'next401' | 'writeFault'>>) =>
  page.evaluate((c) => void Object.assign(window.mock.controls, c), change);
export const token = (page: Page) => page.evaluate(() => sessionStorage.getItem('deliver.token'));
export const heading = (page: Page) => page.locator('main h1');
export const galaxy = (page: Page) => page.getByRole('combobox', { name: 'Galaxy, your project' });
/** The word about the connection. A healthy one has none. */
export const word = (page: Page) => page.getByRole('banner').locator('.word');
export const help = (page: Page) => page.getByRole('button', { name: 'What the words mean' });
export const menu = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
/** The four pages: address, name in the menu, title. */
export const PAGES = [['now', 'Sky', 'Before the first star'], ['plans', 'Stars', 'Stars'], ['records', 'Horizon', 'Event horizon'], ['beacons', 'Beacons', 'Beacons']] as const;
