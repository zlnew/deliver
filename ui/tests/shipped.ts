import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import { startSite } from './site.mjs';
import type { Site } from './site.mjs';

/** The files that ship, with their service worker, on a server that the test can change. */
export const test = base.extend<{ site: Site }>({
  site: async ({ context }, use, info) => {
    await context.addInitScript(() => localStorage.setItem('deliver.guide', 'seen'));
    const site = await startSite(7530 + info.parallelIndex);
    await use(site);
    await site.stop().catch(() => undefined);
  },
});
export { expect };

export const cacheNames = (page: Page): Promise<string[]> => page.evaluate(() => caches.keys());
export const cachedPaths = (page: Page): Promise<string[]> => page.evaluate(async () => {
  const paths: string[] = [];
  for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
  return paths.sort();
});
/** The page has a service worker that answers for it, and everything is on the device. */
export const installed = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(async () => navigator.serviceWorker.controller?.state === 'activated' && (await caches.keys()).length > 0)).toBe(true);
/** Opens a page and waits until it could start without a connection. */
export async function visit(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await installed(page);
}
export const shownPage = (page: Page) => page.locator('main > div:not([inert])');
export const waitingWorker = (page: Page): Promise<boolean> => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting));

/** The offline copy, as it lies on the device. */
export const savedLists = (page: Page): Promise<Record<string, unknown>[]> => page.evaluate(async () => {
  const known = (await indexedDB.databases()).some((d) => d.name === 'deliver-summaries');
  if (!known) return [];
  const wait = <T>(request: IDBRequest<T>): Promise<T> => new Promise((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
  const db = await wait(indexedDB.open('deliver-summaries'));
  try {
    return await wait(db.transaction('summaries').objectStore('summaries').getAll()) as Record<string, unknown>[];
  } finally {
    db.close();
  }
});
