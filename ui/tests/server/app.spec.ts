import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

/** The files that ship, in a browser, with the real server behind them. */
const healthy = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
const galaxy = (page: Page) => page.getByRole('combobox', { name: 'Galaxy, your project' });
const h1 = (page: Page) => page.locator('main h1');
const signedIn = (page: Page, token: string) => page.addInitScript((t) => sessionStorage.setItem('novalit.token', t), token);

test('the app signs in and shows its four pages, with every answer from the real server and nothing from elsewhere', async ({ page, novalit, site, slug }) => {
  const broken: string[] = [];
  const foreign: string[] = [];
  page.on('pageerror', (e) => broken.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) broken.push(m.text()); });
  page.on('request', (r) => { if (new URL(r.url()).origin !== new URL(site).origin) foreign.push(r.url()); });
  await page.goto(`${site}#/${slug}/now`);
  // Without a token the server tells nothing, not even that there is a project.
  await expect(page.getByLabel('Your key, the access token')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Payments');
  await page.getByLabel('Your key, the access token').fill('not-the-token');
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await expect(page.getByRole('alert')).toContainText('This key does not fit.');
  await page.getByLabel('Your key, the access token').fill(novalit.token);
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await healthy(page);
  await expect(galaxy(page)).toHaveValue(slug);
  for (const [name, title] of [['Stars', 'Stars'], ['Horizon', 'Event horizon'], ['Beacons', 'Beacons'], ['Sky', '0 of 1 planet is lit']] as const) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(h1(page)).toHaveText(title);
  }
  expect(broken).toEqual([]);
  expect(foreign).toEqual([]);
  // The token is kept for the tab, and nowhere else.
  const kept = await page.evaluate(async () => JSON.stringify({ local: { ...localStorage }, cookies: document.cookie, databases: await indexedDB.databases(), address: location.href }));
  expect(kept).not.toContain(novalit.token);
});

test('without the token, no address of the server says anything', async ({ novalit, slug }) => {
  const at = `/projects/${slug}`;
  for (const path of ['/projects', at, `${at}/events`, `${at}/tasks`, `${at}/attention`, `${at}/webhooks`, `/events?project=${slug}`]) {
    for (const authorization of [undefined, 'Bearer wrong']) {
      const answer = await fetch(`${novalit.base}/api/v1${path}`, authorization ? { headers: { authorization } } : {});
      expect(answer.status, path).toBe(401);
      expect(await answer.text(), path).not.toContain('Payments');
    }
  }
});

test('a name with markup in it stays text', async ({ page, novalit, site, slug }) => {
  const name = '<img src=x onerror="document.title=1"> & <b>bold</b>';
  await novalit.call('POST', '/projects', { slug: `${slug}-x`, name });
  await signedIn(page, novalit.token);
  await page.goto(`${site}#/${slug}-x/plans`);
  await healthy(page);
  await expect(galaxy(page).locator('option:checked')).toHaveText(name);
  await expect(page.locator('img')).toHaveCount(0);
  await expect(page).toHaveTitle('Stars, NovaLit');
});

test('switching project: nothing is asked about the old one any more, and its late refusal does not sign out', async ({ page, novalit, site, slug }) => {
  const other = `${slug}-b`;
  await novalit.call('POST', '/projects', { slug: other, name: 'Publishing' });
  await signedIn(page, novalit.token);
  // The stream of the first project is held, and answers with a refusal after the person has left.
  let refuse = (): void => {};
  let answered: Promise<unknown> = Promise.resolve();
  const left = new Promise<void>((done) => { refuse = done; });
  await page.route((url) => url.pathname.endsWith('/events') && url.searchParams.get('project') === slug, async (route) => {
    await left;
    answered = route.fulfill({ status: 401, contentType: 'application/json', body: '{"ok":false,"error":{"code":"UNAUTHORIZED","message":"No"}}' }).catch(() => null);
  });
  const held = page.waitForRequest((r) => r.url().includes('/events') && r.url().includes(slug));
  await page.goto(`${site}#/${slug}/now`);
  await held;
  await galaxy(page).selectOption(other);
  await healthy(page);
  const late: string[] = [];
  page.on('request', (r) => { if (r.url().includes(`${slug}`) && !r.url().includes(other)) late.push(r.url()); });
  refuse();
  await page.waitForTimeout(1500);
  await answered;
  await healthy(page);
  await expect(page.getByLabel('Your key, the access token')).toHaveCount(0);
  expect(late).toEqual([]);
});
