import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Controls } from '../src/mock/controls.svelte.ts';

export const FAST = 'latency=0';
export async function signedIn(page: Page, hash: string, query = FAST): Promise<void> {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      sessionStorage.setItem('deliver.token', 'demo');
      // These people have been here before. The guide has its own tests.
      localStorage.setItem('deliver.guide', 'seen');
    }
  });
  await page.goto(`/?${query}#/${hash}`);
}
/** Nothing on screen says that all is well, so the tests ask the page itself. */
export const live = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
export const set = (page: Page, change: Partial<Pick<Controls, 'latency' | 'offline' | 'failNext' | 'next401' | 'writeFault'>>) =>
  page.evaluate((c) => void Object.assign(window.mock.controls, c), change);
export const token = (page: Page) => page.evaluate(() => sessionStorage.getItem('deliver.token'));
/** The page being shown. While pages swap, the leaving one is still there but inert. */
export const heading = (page: Page) => page.locator('main > div:not([inert]) h1');
export const row = (page: Page, key: string) => page.locator(`[data-row="${key}"]`);
