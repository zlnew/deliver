import type { Page } from '@playwright/test';
import { cacheNames, expect, installed, healthy, test, visit } from './shipped.ts';

/** What the old UI left on a device goes away when the new one starts. Open tabs of the old UI:
 *  `worker.spec.ts`. */
const START = '#/billing/plans';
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
test('the saved list of the old UI is deleted, and the app works', async ({ site, page }) => {
  await page.goto(`${site.url}favicon.svg`);
  await oldList(page);
  expect(await databases(page)).toEqual(['deliver-offline']);
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  await expect.poll(() => databases(page)).toEqual([]);
});

test('the saved lists of the version before this one are deleted too: they have titles of tasks', async ({ site, page }) => {
  await page.goto(`${site.url}favicon.svg`);
  await page.evaluate(() => new Promise<void>((done) => {
    const request = indexedDB.open('deliver-summaries', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('summaries', { keyPath: 'slug' }).put({ slug: 'billing', syncedAt: 1, rows: [{ key: 'TASK-001', title: 'Old', state: 'Ready' }] });
    request.onsuccess = () => { request.result.close(); done(); };
  }));
  expect(await databases(page)).toEqual(['deliver-summaries']);
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  await expect.poll(() => databases(page)).toEqual([]);
});

test('a tab that still uses the old list does not hold up the app, and the list goes when it is closed', async ({ site, page, context }) => {
  await page.goto(`${site.url}favicon.svg`);
  await oldList(page, true);
  const next = await context.newPage();
  await visit(next, `${site.url}${START}`);
  await healthy(next);
  await page.close();
  await expect.poll(() => databases(next)).toEqual([]);
});

test('a browser that refuses to delete the old list does not stop the app', async ({ site, page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => { IDBFactory.prototype.deleteDatabase = () => { document.documentElement.dataset.asked = 'yes'; throw new DOMException('no', 'SecurityError'); }; });
  await page.goto(`${site.url}${START}`);
  await healthy(page);
  await expect(page.locator('html')).toHaveAttribute('data-asked', 'yes');
  expect(errors).toEqual([]);
});

test('the new worker deletes every cache of the old UI, and only those', async ({ site, page }) => {
  await page.goto(`${site.url}favicon.svg`);
  // Every name that the old worker ever had, and one of the versions up to beta 3.
  await page.evaluate(async () => { for (const name of ['deliver-shell-v1', 'deliver-shell-v2', 'deliver-shell-v3', 'deliver-shell-0123456789abcdef', 'of-somebody-else']) await caches.open(name); });
  await visit(page, `${site.url}${START}`);
  const left = [expect.stringMatching(/^novalit-shell-[0-9a-f]{16}$/), 'of-somebody-else'];
  await expect.poll(async () => (await cacheNames(page)).toSorted()).toEqual(left);
  await page.reload();
  await installed(page);
  await healthy(page);
  expect((await cacheNames(page)).toSorted()).toEqual(left);
});
