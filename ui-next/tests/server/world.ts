import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Store } from '../../src/mock/store.ts';
import { freePorts, serve, startDeliver, startSite } from './deliver.mjs';
import type { Deliver } from './deliver.mjs';
import { seedMockup } from './seed.ts';

/** The shipped app on a real `deliver serve` that has the data of the mockup. Every test has a server
 *  of its own, so the numbers are always those of the mockup. */
export interface World { deliver: Deliver; site: string; store: Store }
export const test = base.extend<{ world: World }>({
  world: async ({}, use, info) => {
    const [api, address, pagePort] = await freePorts(7528 + 8 * info.parallelIndex, 3);
    const deliver = await startDeliver(api!);
    let site: Awaited<ReturnType<typeof startSite>> | null = null;
    try {
      site = await startSite(address!, deliver.base, { serve, pagePort: pagePort! });
      await use({ deliver, site: site.url, store: await seedMockup(deliver) });
    } finally {
      site?.close();
      await deliver.remove();
    }
  },
});

export const shown = (page: Page) => page.locator('main > div:not([inert])');
export const heading = (page: Page) => shown(page).locator('h1');
export const row = (page: Page, key: string) => shown(page).locator(`[data-row="${key}"]`);
export const banner = (page: Page) => shown(page).getByRole('region', { name: 'Pending decision' });
/** The word in the top bar. A healthy connection has none. */
export const word = (page: Page) => page.getByRole('banner').locator('.slot button');
export const healthy = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy', { timeout: 15_000 });
export const decide = (page: Page) => shown(page).getByRole('button', { name: 'Make a decision' });
/** Somebody who signed in before and knows the guide. */
export async function open(page: Page, { deliver, site }: World, hash: string): Promise<void> {
  await page.addInitScript((token) => { localStorage.setItem('deliver.guide', 'seen'); sessionStorage.setItem('deliver.token', token); }, deliver.token);
  await page.goto(`${site}#/${hash}`);
  await healthy(page);
}
export async function approve(page: Page): Promise<void> {
  await decide(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click();
}
export const grants = async ({ deliver }: World): Promise<number> => (await deliver.call<{ stats: { by_state: Record<string, number> } }>('GET', '/projects/billing')).stats.by_state['DELIVERED'] ?? 0;
export { expect };
