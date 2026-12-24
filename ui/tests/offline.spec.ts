import type { Page } from '@playwright/test';
import { cachedPaths, expect, savedLists, shownPage, test, visit } from './shipped.ts';

/** The shipped build without a connection: the port of the old UI's `offline.spec.ts`. README.md lists the
 *  old tests, and which were not kept. */
const REVIEW = '#/billing/attention';
const TOKEN = 'offline-test-token-0000';
const rows = (page: Page) => shownPage(page).locator('[data-row]');
const healthy = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
const word = (page: Page) => page.getByRole('banner').locator('.slot button');
const why = (page: Page) => page.locator('[data-why]').filter({ hasText: /\S/ }).first();
const verify = (page: Page) => page.getByRole('button', { name: 'Verify receipts' });
const saved = async (page: Page, slug: string): Promise<boolean> => (await savedLists(page)).some((s) => s['slug'] === slug);
async function signIn(page: Page): Promise<void> {
  await page.locator('#token').fill(TOKEN);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// Old test 1.
test('a cold start without a connection and without a saved list: the page, what is wrong, and one button', async ({ site, page, context }) => {
  site.token = TOKEN;
  await visit(page, `${site.url}${REVIEW}`);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await context.setOffline(true);
  await site.stop();
  await page.reload();
  await expect(shownPage(page).getByRole('heading', { level: 1 })).toHaveText('Review');
  await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
  await expect(shownPage(page)).toContainText('Nothing is saved on this device yet. Check your connection, then try again.');
  await expect(shownPage(page).getByRole('listitem')).toHaveCount(0);
  // Nothing can be decided or sent from here.
  await expect(shownPage(page).getByRole('button')).toHaveText(['Reconnect']);
  await context.setOffline(false);
  await site.start();
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

// Old test 2.
test('a cold start with the network cut shows the saved list, says how old it is, and why nothing can be decided', async ({ site, page, context }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await healthy(page);
  await expect.poll(() => saved(page, 'billing')).toBe(true);
  const lists = await savedLists(page);
  expect(lists).toHaveLength(1);
  expect(Object.keys(lists[0]!).sort()).toEqual(['rows', 'slug', 'syncedAt']);
  expect(lists[0]!['rows']).toEqual([
    { key: 'TASK-001', title: 'Stop refunds over the limit', state: 'Needs review' }, { key: 'TASK-002', title: 'Write the payout report', state: 'Needs review' },
  ]);
  expect(JSON.stringify(lists)).not.toMatch(/PRIVATE|abab/);
  await context.setOffline(true);
  await site.stop();
  const cold = await context.newPage();
  await page.close();
  await cold.goto(`${site.url}${REVIEW}`);
  const list = shownPage(cold).getByRole('listitem');
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText('Stop refunds over the limit');
  await expect(shownPage(cold)).toContainText(/This list was saved on this device today at .+ It may be out of date\. You can read it, but you cannot decide until you are back\./);
  await expect(shownPage(cold).getByRole('button')).toHaveText(['Reconnect']);
  await expect(cold.getByRole('navigation', { name: 'Workspace' }).locator('a[href]')).toHaveCount(0);
  // Back again.
  await context.setOffline(false);
  await site.start();
  await cold.getByRole('button', { name: 'Reconnect' }).click();
  await expect(rows(cold)).toHaveCount(2);
  await healthy(cold);
});

test('the installed app starts without a project in its address: the list that was saved last is shown, by name', async ({ site, page, context }) => {
  for (const slug of ['billing', 'editorial']) {
    await page.goto(`${site.url}#/${slug}/attention`);
    await healthy(page);
    await expect.poll(() => saved(page, slug)).toBe(true);
  }
  await visit(page, `${site.url}#/editorial/attention`);
  await site.stop();
  const cold = await context.newPage();
  await cold.goto(site.url);
  await expect(shownPage(cold).getByRole('listitem')).toHaveCount(1);
  await expect(shownPage(cold)).toContainText('Check the style guide');
  await expect(shownPage(cold)).toContainText('The list saved most recently is for the project “editorial”.');
  await site.start();
  await cold.getByRole('button', { name: 'Reconnect' }).click();
  await healthy(cold);
  await expect(cold.getByRole('button', { name: 'Switch project: Publishing' })).toBeVisible();
});

test('a proxy in front of a stopped server: the saved list, too', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await expect.poll(() => saved(page, 'billing')).toBe(true);
  site.mode = 'gateway';
  await page.reload();
  await expect(shownPage(page).getByRole('listitem')).toHaveCount(2);
});

// Old tests 3 and 12.
test('writing is off without a connection and while the newest data loads, with the reason, and on again after it', async ({ site, page }) => {
  await visit(page, `${site.url}#/billing/ledger`);
  await healthy(page);
  await expect(verify(page)).toBeEnabled();
  site.stream = 'down';
  site.drop();
  await expect(word(page)).toHaveText('Offline');
  await expect(verify(page)).toBeDisabled();
  await expect(why(page)).toHaveText('You are offline. This works when you are back.');
  // The stream is back, but one answer is not. A change that arrives now is not lost.
  let release = (): void => {};
  site.gate = new Promise((done) => { release = done; });
  site.stream = 'on';
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(word(page)).toHaveText('Updating…');
  await expect(verify(page)).toBeDisabled();
  await expect(why(page)).toHaveText('Updating. This works again in a moment.');
  site.work['billing']!.tasks[0] = 'Stop refunds over the new limit';
  site.push('billing', 'evt-200');
  await expect(verify(page)).toBeDisabled();
  release();
  site.gate = null;
  await healthy(page);
  await expect(verify(page)).toBeEnabled();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: /^Review/ }).click();
  await expect(rows(page).first()).toContainText('Stop refunds over the new limit');
});

// Old test 12, for the export. The button is watched, so a short moment counts too.
test('the export stays off for as long as the newest data loads', async ({ site, page }) => {
  await visit(page, `${site.url}#/billing/pulse`);
  await healthy(page);
  const report = page.getByRole('button', { name: 'Export report' });
  await expect(report).toBeEnabled();
  site.stream = 'down';
  site.drop();
  await expect(word(page)).toHaveText('Offline');
  await expect(report).toBeDisabled();
  await report.evaluate((button) => {
    const seen: boolean[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => seen.push((button as HTMLButtonElement).disabled)).observe(button, { attributeFilter: ['disabled'] });
  });
  const changes = () => page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
  let answer = (): void => {};
  site.gate = new Promise((done) => { answer = done; });
  site.stream = 'on';
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(word(page)).toHaveText('Updating…');
  await expect.poll(() => site.open()).toEqual(['billing']);
  site.push('billing', 'evt-200');
  await page.waitForTimeout(500);
  await expect(word(page)).toHaveText('Updating…');
  await expect(report).toBeDisabled();
  expect(await changes()).not.toContain(false);
  answer();
  site.gate = null;
  await healthy(page);
  await expect(report).toBeEnabled();
  expect(await changes()).toContain(false);
});

// Old test 8.
test('a decision without an answer: after a look at the server it is sent again with the key of the first time', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}/ATN-001`);
  await healthy(page);
  const path = '/api/v1/projects/billing/attention/ATN-001';
  const sent = () => site.log.filter((r) => r.method === 'POST' && r.path === `${path}/resolve`).map((r) => r.key);
  site.loseAnswer = true;
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click();
  const banner = shownPage(page).getByRole('region', { name: 'Pending decision' });
  await expect(banner).toContainText('We don’t know yet if your decision was saved.');
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatch(/^web-[0-9a-f]{32}$/);
  // The look at the server: the review is still open.
  const reads = site.count('GET', path);
  await healthy(page);
  await banner.getByRole('button', { name: 'Check again' }).click();
  await expect.poll(() => site.count('GET', path)).toBeGreaterThan(reads);
  await expect(banner).toContainText('It still shows as waiting.');
  // Reading never sends.
  expect(sent()).toHaveLength(1);
  await banner.getByRole('button', { name: 'Send again' }).click();
  await expect(banner).toHaveCount(0);
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).toBe(sent()[0]);
});

// Old test 4. The copy of the project that was left stays: see README.md.
test('switching project ends the old stream and never mixes two lists', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await healthy(page);
  expect(site.open()).toEqual(['billing']);
  await page.getByRole('button', { name: /^Switch project/ }).click();
  await page.getByRole('dialog').getByText('Publishing').click();
  await expect(rows(page)).toHaveCount(1);
  await healthy(page);
  expect(site.open()).toEqual(['editorial']);
  site.push('billing', 'evt-late');
  await expect(page.locator('body')).not.toContainText('Stop refunds over the limit');
  await expect.poll(() => saved(page, 'editorial')).toBe(true);
  await site.stop();
  await page.reload();
  await expect(shownPage(page).getByRole('listitem')).toHaveCount(1);
  await expect(shownPage(page)).toContainText('Check the style guide');
  await expect(page.locator('body')).not.toContainText('Stop refunds over the limit');
});

// Old test 5.
test('a server that begins to ask for a token: the saved lists are deleted, and only public files stay', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await expect.poll(() => saved(page, 'billing')).toBe(true);
  site.token = TOKEN;
  site.drop();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect.poll(() => savedLists(page)).toEqual([]);
  const paths = await cachedPaths(page);
  expect(paths).toContain('/');
  expect(paths.filter((p) => !/^\/(assets\/.+|icons\/.+|favicon\.(ico|svg)|manifest\.webmanifest)?$/.test(p))).toEqual([]);
});

// Old test 9. The token of the tab is in its session storage now, and only there (UI design §5).
test('the token is kept for the tab and nowhere else, and with a token no list is saved', async ({ site, page, context }) => {
  site.token = TOKEN;
  await visit(page, `${site.url}${REVIEW}`);
  await signIn(page);
  await expect(rows(page)).toHaveCount(2);
  await healthy(page);
  await page.waitForTimeout(300);
  expect(await savedLists(page)).toEqual([]);
  const found = await page.evaluate(async (token) => {
    const places: Record<string, string> = { address: location.href, local: JSON.stringify(localStorage), databases: JSON.stringify(await indexedDB.databases()), cookies: document.cookie, session: JSON.stringify(sessionStorage) };
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) places[`cache ${request.url}`] = request.url + JSON.stringify([...request.headers]) + await (await cache.match(request, { ignoreVary: true }))!.text();
    }
    return Object.entries(places).filter(([, text]) => text.includes(token)).map(([name]) => name);
  }, TOKEN);
  expect(found).toEqual(['session']);
  expect(JSON.stringify(await context.cookies())).not.toContain(TOKEN);
  expect(site.log.filter((r) => r.authorization !== null && !r.path.startsWith('/api/'))).toEqual([]);
});

// Old test 10.
test('a position that the server does not know: the page starts again from now and is healthy', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await healthy(page);
  site.push('billing', 'evt-300');
  site.stream = 'unknown position';
  await page.waitForTimeout(100);
  site.drop();
  await expect.poll(() => site.log.some((r) => r.position === 'evt-300')).toBe(true);
  await healthy(page);
  expect(site.log.filter((r) => r.path === '/api/v1/events').at(-1)?.position).toBeNull();
});

// Old test 11. Lists may be read before the stream is open, because they are read again after it (§6.4).
test('nothing counts as new that was read before the stream was open', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await healthy(page);
  await page.getByRole('button', { name: /^Switch project/ }).click();
  await page.getByRole('dialog').getByText('Publishing').click();
  await expect(rows(page)).toHaveCount(1);
  await healthy(page);
  for (const slug of ['billing', 'editorial']) {
    const stream = site.log.findIndex((r) => r.path === '/api/v1/events' && r.project === slug);
    expect(stream).toBeGreaterThan(-1);
    expect(site.log.slice(stream).filter((r) => r.path === `/api/v1/projects/${slug}/attention`), slug).not.toEqual([]);
  }
});

test('the page is not healthy before the stream is open and everything was read again after that', async ({ site, page }) => {
  const reads = (from: number, area: string) => site.log.slice(from).filter((r) => r.method === 'GET' && r.path === `/api/v1/projects/billing${area}`).length;
  let open = (): void => {};
  let answer = (): void => {};
  site.hold = new Promise((done) => { open = done; });
  await page.goto(`${site.url}${REVIEW}`);
  // The lists are there, and the server took the request for the stream, but sent no header yet.
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(() => site.count('GET', '/api/v1/events')).toBe(1);
  await expect(word(page)).toHaveText('Updating…');
  await page.waitForTimeout(500);
  await expect(word(page)).toHaveText('Updating…');
  // It opens. One of the fresh answers is late.
  const before = site.log.length;
  expect(reads(0, '/attention')).toBeGreaterThan(0);
  site.gate = new Promise((done) => { answer = done; });
  site.work['billing']!.tasks[0] = 'Stop refunds over the new limit';
  open();
  site.hold = null;
  await expect.poll(() => reads(before, '')).toBe(1);
  await expect.poll(() => reads(before, '/attention')).toBe(1);
  // What changed before the stream was open is on the screen, although no event told it.
  await expect(rows(page).first()).toContainText('Stop refunds over the new limit');
  await page.waitForTimeout(500);
  await expect(page.locator('.app')).not.toHaveAttribute('data-connection', 'healthy');
  await expect(word(page)).toHaveText('Updating…');
  answer();
  site.gate = null;
  await healthy(page);
});

test('a server that takes requests and never answers: the saved list is there while the page goes on asking', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await expect.poll(() => saved(page, 'billing')).toBe(true);
  site.mode = 'silent';
  await page.goto(`${site.url}?again#/billing/attention`);
  await expect(shownPage(page).getByRole('heading', { name: 'The server does not answer yet' })).toBeVisible({ timeout: 10_000 });
  await expect(shownPage(page).getByRole('listitem')).toHaveCount(2);
  await expect(shownPage(page)).toContainText('You can read it, but you cannot decide until the server answers.');
  await expect(shownPage(page).getByRole('button')).toHaveCount(0);
});

test('a start without a project in the address, and a server that never answers: whose list it is stays there when the page gives up', async ({ site, page }) => {
  await visit(page, `${site.url}${REVIEW}`);
  await expect.poll(() => saved(page, 'billing')).toBe(true);
  site.mode = 'silent';
  await page.goto(`${site.url}?again`);
  const whose = shownPage(page).getByText('The list saved most recently is for the project “billing”.');
  await expect(page.getByRole('heading', { name: 'The server does not answer yet' })).toBeVisible({ timeout: 10_000 });
  await expect(whose).toBeVisible();
  // The request ends without an answer, as it does after 30 seconds.
  await site.stop();
  await expect(shownPage(page).getByRole('heading', { name: 'You are offline' })).toBeVisible();
  await expect(whose).toBeVisible();
  site.mode = 'on';
  await site.start();
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await healthy(page);
});

test('a slow server and nothing saved: only the empty lines of a page that loads', async ({ site, page }) => {
  site.token = TOKEN;
  await visit(page, `${site.url}${REVIEW}`);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await signIn(page);
  await healthy(page);
  site.mode = 'silent';
  await page.goto(`${site.url}?again#/billing/attention`);
  await expect(page.locator('.app')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(4000);
  await expect(page.getByRole('heading', { name: 'The server does not answer yet' })).toHaveCount(0);
  await expect(shownPage(page).locator('.waiting')).toBeVisible();
});
