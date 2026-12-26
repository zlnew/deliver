import type { Page } from '@playwright/test';
import { cachedPaths, expect, healthy, test, visit } from './shipped.ts';

/** Offline behavior of the shipped build. The app itself is on the device, and nothing from the projects. */
const START = '#/billing/plans';
const TOKEN = 'offline-test-token-0000';
const word = (page: Page) => page.getByRole('banner').locator('.word');
const galaxy = (page: Page) => page.getByRole('combobox', { name: 'Galaxy, your project' });
const offline = (page: Page) => page.getByRole('heading', { name: 'You are out of reach', level: 1 });
async function signIn(page: Page): Promise<void> {
  await page.getByLabel('Your key, the access token').fill(TOKEN);
  await page.getByRole('button', { name: 'Open the sky' }).click();
}
/** Where a text is kept on this device. */
const placesOf = (page: Page, text: string): Promise<string[]> => page.evaluate(async (wanted) => {
  const places: Record<string, string> = { address: location.href, local: JSON.stringify(localStorage), databases: JSON.stringify(await indexedDB.databases()), cookies: document.cookie, session: JSON.stringify(sessionStorage) };
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) places[`cache ${request.url}`] = request.url + JSON.stringify([...request.headers]) + await (await cache.match(request, { ignoreVary: true }))!.text();
  }
  return Object.entries(places).filter(([, kept]) => kept.includes(wanted)).map(([name]) => name);
}, text);

for (const what of ['stopped', 'gateway'] as const) test(`a cold start without the server (${what}): the page, what is wrong, and one button that brings it back`, async ({ site, page, context }) => {
  site.projects['billing'] = 'Quiet harbour';
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  if (what === 'stopped') {
    await context.setOffline(true);
    await site.stop();
  } else site.mode = 'gateway';
  const cold = await context.newPage();
  await page.close();
  await cold.goto(`${site.url}${START}`);
  await expect(offline(cold)).toBeVisible();
  await expect(cold.locator('main')).toContainText('No light comes through. Check your connection, then reach out again.');
  await expect(cold.locator('main').getByRole('button')).toHaveText(['Reach out again']);
  // Nothing of the projects was kept, so there is nothing to show.
  await expect(cold.getByText('Quiet harbour')).toHaveCount(0);
  expect(await placesOf(cold, 'Quiet harbour')).toEqual([]);
  if (what === 'stopped') {
    await context.setOffline(false);
    await site.start();
  } else site.mode = 'on';
  await cold.getByRole('button', { name: 'Reach out again' }).click();
  await healthy(cold);
  await expect(galaxy(cold).locator('option:checked')).toHaveText('Quiet harbour');
});

test('switching project ends the old stream', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  expect(site.open()).toEqual(['billing']);
  await galaxy(page).selectOption('Publishing');
  await expect(page).toHaveURL(/#\/editorial\/now$/);
  await healthy(page);
  await expect.poll(() => site.open()).toEqual(['editorial']);
});

test('a server that begins to ask for a token: the page signs out, and only public files stay', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  site.token = TOKEN;
  site.drop();
  await expect(page.getByRole('button', { name: 'Open the sky' })).toBeVisible();
  await expect(page.getByText('Payments')).toHaveCount(0);
  const paths = await cachedPaths(page);
  expect(paths).toContain('/');
  expect(paths.filter((p) => !/^\/(assets\/.+|icons\/.+|favicon\.(ico|svg)|manifest\.webmanifest)?$/.test(p))).toEqual([]);
});

// The tab stores its token only in session storage.
test('the token is kept for the tab and nowhere else', async ({ site, page, context }) => {
  site.token = TOKEN;
  await visit(page, `${site.url}${START}`);
  await signIn(page);
  await healthy(page);
  expect(await placesOf(page, TOKEN)).toEqual(['session']);
  expect(JSON.stringify(await context.cookies())).not.toContain(TOKEN);
  expect(site.log.filter((r) => r.authorization !== null && !r.path.startsWith('/api/'))).toEqual([]);
});

test('a position that the server does not know: the page starts again from now and is healthy', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  site.push('billing', 'evt-300');
  site.stream = 'unknown position';
  await page.waitForTimeout(100);
  site.drop();
  await expect.poll(() => site.log.some((r) => r.position === 'evt-300')).toBe(true);
  await healthy(page);
  expect(site.log.filter((r) => r.path === '/api/v1/events').at(-1)?.position).toBeNull();
});

test('the page is not healthy before the stream is open and everything was read again after that', async ({ site, page }) => {
  let open = (): void => {};
  let answer = (): void => {};
  site.hold = new Promise((done) => { open = done; });
  await page.goto(`${site.url}${START}`);
  // The projects are there, and the server took the request for the stream, but sent no header yet.
  await expect(galaxy(page)).toBeVisible();
  await expect.poll(() => site.count('GET', '/api/v1/events')).toBe(1);
  await expect(word(page)).toHaveText('Light arriving…');
  await page.waitForTimeout(500);
  await expect(word(page)).toHaveText('Light arriving…');
  // It opens. The fresh answer is late.
  const before = site.count('GET', '/api/v1/projects');
  site.gate = new Promise((done) => { answer = done; });
  site.projects['billing'] = 'Money';
  open();
  site.hold = null;
  await expect.poll(() => site.count('GET', '/api/v1/projects')).toBe(before + 1);
  await page.waitForTimeout(500);
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  await expect(word(page)).toHaveText('Light arriving…');
  answer();
  site.gate = null;
  await healthy(page);
  // What changed before the stream was open is on the screen, although no event told it.
  await expect(galaxy(page).locator('option:checked')).toHaveText('Money');
});

test('a change that arrives while the newest data loads is not lost', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  site.stream = 'down';
  site.drop();
  await expect(word(page)).toHaveText('Out of reach');
  let release = (): void => {};
  site.gate = new Promise((done) => { release = done; });
  site.stream = 'on';
  await page.getByRole('button', { name: 'Reach out again' }).click();
  await expect(word(page)).toHaveText('Light arriving…');
  await expect.poll(() => site.open()).toEqual(['billing']);
  site.projects['billing'] = 'Money';
  site.push('billing', 'evt-200');
  await page.waitForTimeout(300);
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  release();
  site.gate = null;
  await healthy(page);
  await expect(galaxy(page).locator('option:checked')).toHaveText('Money');
});

test('a server that takes requests and never answers: the page says so while it goes on asking, and then that it is offline', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  site.mode = 'silent';
  await page.goto(`${site.url}?again${START}`);
  await expect(page.getByRole('heading', { name: 'It is very quiet' })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('main').getByRole('button')).toHaveCount(0);
  // The request ends without an answer, as it does after 30 seconds.
  await site.stop();
  await expect(offline(page)).toBeVisible();
  site.mode = 'on';
  await site.start();
  await page.getByRole('button', { name: 'Reach out again' }).click();
  await healthy(page);
});
