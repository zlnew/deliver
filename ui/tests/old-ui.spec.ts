import type { Page } from '@playwright/test';
import { cacheNames, expect, installed, shownPage, test, visit } from './shipped.ts';

/** What the old UI left on a device goes away when the new one starts. Open tabs of the old UI:
 *  `worker.spec.ts`. */
const REVIEW = '#/billing/attention';
const databases = (page: Page): Promise<(string | undefined)[]> => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
/** The saved list, made as the old UI made it. `keep` leaves the database open. */
const oldList = (page: Page, keep = false): Promise<void> => page.evaluate((open) => new Promise<void>((done, fail) => {
  const request = indexedDB.open('deliver-offline', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('snapshots', { keyPath: 'key' });
  request.onerror = () => fail(request.error);
  request.onsuccess = () => {
    const write = request.result.transaction('snapshots', 'readwrite');
    write.objectStore('snapshots').put({ key: 'a|b', origin: 'a', projectId: 'b', slug: 'billing', syncedAt: '2026-12-24T09:00:00.000Z', lastEventId: null, rows: [{ attentionKey: 'ATN-001', taskKey: 'TASK-001', title: 'Old', status: 'OPEN', reason: null }] });
    write.oncomplete = () => {
      if (!open) request.result.close();
      done();
    };
  };
}), keep);
const works = async (page: Page): Promise<void> => {
  await expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
  await expect(shownPage(page).locator('[data-row]')).toHaveCount(2);
};

test('the saved list of the old UI is deleted, and the app works', async ({ site, page }) => {
  await page.goto(`${site.url}favicon.svg`);
  await oldList(page);
  expect(await databases(page)).toEqual(['deliver-offline']);
  await visit(page, `${site.url}${REVIEW}`);
  await works(page);
  // The list of this UI stays.
  await expect.poll(() => databases(page)).toEqual(['deliver-summaries']);
});

test('a tab that still uses the old list does not hold up the app, and the list goes when it is closed', async ({ site, page, context }) => {
  await page.goto(`${site.url}favicon.svg`);
  await oldList(page, true);
  const next = await context.newPage();
  await visit(next, `${site.url}${REVIEW}`);
  await works(next);
  await page.close();
  await expect.poll(() => databases(next)).toEqual(['deliver-summaries']);
});

test('a browser that refuses to delete the old list does not stop the app', async ({ site, page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => { IDBFactory.prototype.deleteDatabase = () => { document.documentElement.dataset.asked = 'yes'; throw new DOMException('no', 'SecurityError'); }; });
  await page.goto(`${site.url}${REVIEW}`);
  await works(page);
  await expect(page.locator('html')).toHaveAttribute('data-asked', 'yes');
  expect(errors).toEqual([]);
});

test('the new worker deletes every cache of the old UI, and only those', async ({ site, page }) => {
  await page.goto(`${site.url}favicon.svg`);
  // Every name that the old worker ever had.
  await page.evaluate(async () => { for (const name of ['deliver-shell-v1', 'deliver-shell-v2', 'deliver-shell-v3', 'of-somebody-else']) await caches.open(name); });
  await visit(page, `${site.url}${REVIEW}`);
  const left = [expect.stringMatching(/^deliver-shell-[0-9a-f]{16}$/), 'of-somebody-else'];
  await expect.poll(async () => (await cacheNames(page)).toSorted()).toEqual(left);
  await page.reload();
  await installed(page);
  await works(page);
  expect((await cacheNames(page)).toSorted()).toEqual(left);
});
