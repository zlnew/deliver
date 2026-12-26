import type { BrowserContext, Page } from '@playwright/test';
import { readBuild, releaseCheck, sha256 } from './build.mjs';
import { cacheNames, cachedPaths, expect, installed, healthy, test, visit, waitingWorker } from './shipped.ts';
import { BETA_3, MANIFEST_ONLY, NEW_CODE, PAGE_ONLY, oldRelease, release } from './site.mjs';

/** Service worker behavior in the shipped build (REST contract §6.9). */
const START = '#/billing/plans';
const publicUrl = (path: string): string => (path === 'index.html' ? '/' : `/${path}`);
const inWorker = (source: string) => {
  const list = (name: string): string[] => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]+\\]);`).exec(source)?.[1] ?? 'null') as string[];
  return { cache: /const CACHE = "([^"]+)";/.exec(source)?.[1], all: list('PRECACHE'), networkFirst: list('NETWORK_FIRST') };
};
const text = (page: Page, path: string): Promise<string> => page.evaluate(async (p) => (await fetch(p)).text(), path);
/** What a cache holds for a path, without asking the worker. */
const kept = (page: Page, cache: string, path: string): Promise<string | null> =>
  page.evaluate(async ([name, p]) => (await (await (await caches.open(name!)).match(p!, { ignoreVary: true }))?.text()) ?? null, [cache, path]);

test('the build writes the list of files, the network-first part and the name into sw.js', () => {
  const build = readBuild('dist');
  const rows = build.manifest.files.filter((f) => f.path !== 'sw.js');
  const { cache, all, networkFirst } = inWorker(build.text('sw.js'));
  expect(all.toSorted()).toEqual(rows.map((f) => publicUrl(f.path)).toSorted());
  expect(networkFirst.toSorted()).toEqual(rows.filter((f) => f.cache === 'revalidate').map((f) => publicUrl(f.path)).toSorted());
  expect(networkFirst).toEqual(expect.arrayContaining(['/', '/manifest.webmanifest', '/icons/192.png']));
  for (const url of all) expect(url).not.toMatch(/^\/(api|mcp|sw\.js|index\.html|manifest\.json)|\.(br|gz)$/);
  const lines = rows.map((f) => [publicUrl(f.path), f.sha256]).sort(([a], [b]) => (a! < b! ? -1 : 1)).map(([url, hash]) => `${url}\n${hash}\n`);
  expect(cache).toBe(`novalit-shell-${sha256(lines.join('')).slice(0, 16)}`);
  expect(build.manifest.files.find((f) => f.path === 'sw.js')?.cache).toBe('revalidate');
});

test('the check of the release accepts the build', () => {
  expect(releaseCheck('dist')).toBe('');
});

for (const [what, change, isNew] of [
  ['index.html', PAGE_ONLY, async (page: Page) => (await page.locator('html').getAttribute('data-release')) === '2'],
  ['manifest.webmanifest', MANIFEST_ONLY, async (page: Page) => (JSON.parse(await text(page, '/manifest.webmanifest')) as { name: string }).name === 'NovaLit 2'],
] as const) test(`a release that changes only ${what} is there on the next load, and only its cache stays`, async ({ site, context }, info) => {
  test.setTimeout(60_000);
  // 1. Build 1, loaded twice. Then build 2 at the same address.
  let page = await context.newPage();
  await visit(page, `${site.url}${START}`);
  await page.reload();
  await healthy(page);
  const first = inWorker(await text(page, '/sw.js'));
  expect(await cacheNames(page)).toEqual([first.cache]);
  expect(await isNew(page)).toBe(false);
  await site.use(await release(info.outputPath('build-2'), change));
  // 2. Another worker and another name, the same lists.
  const second = inWorker(await text(page, '/sw.js'));
  expect(second.cache).not.toBe(first.cache);
  expect([second.all, second.networkFirst]).toEqual([first.all, first.networkFirst]);
  // 3. The next load.
  await page.reload();
  expect(await isNew(page)).toBe(true);
  await expect.poll(() => cacheNames(page)).toContain(second.cache);
  // 4. All tabs closed, one opened.
  const blank = await context.newPage();
  await page.close();
  page = await context.newPage();
  await blank.close();
  await page.goto(`${site.url}${START}`);
  await expect.poll(() => cacheNames(page)).toEqual([second.cache]);
  // 5. A cold start without the server, with a proxy that has no server, and with one that never answers.
  for (const [state, cut] of [
    ['stopped', () => site.stop()],
    ['502', async () => { site.mode = 'gateway'; await site.start(); }],
    ['silent', async () => { site.mode = 'silent'; }],
  ] as const) {
    await cut();
    const next = await context.newPage();
    await page.close();
    page = next;
    await page.goto(`${site.url}${START}`);
    await expect(page.locator('.app'), state).toBeVisible();
    expect(await isNew(page), state).toBe(true);
  }
});

/** The old page, on the device, with the new release waiting on the server. */
async function oldUi(site: import('./site.mjs').Site, page: Page, dir: string): Promise<string> {
  await site.use(await oldRelease(dir));
  await visit(page, `${site.url}#/attention/ATN-001`);
  const [old, ...none] = await cacheNames(page);
  expect(none).toEqual([]);
  expect(old).toMatch(/^deliver-shell-v\d+$/);
  await site.use('dist');
  return old!;
}
const isOld = (page: Page): Promise<boolean> => page.evaluate(() => document.querySelector('#project-switcher') !== null);

/** The browser changes the workers a moment after the last tab closed. Resolves when none waits any more. */
async function workersChanged(page: Page): Promise<() => Promise<void>> {
  const status = new Map<string, string>();
  const cdp = await page.context().newCDPSession(page);
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => { for (const v of versions) status.set(v.versionId, v.status); });
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => [...status.values()].toSorted()).toEqual(['activated', 'installed']);
  return () => expect.poll(() => [...status.values()].filter((s) => s !== 'redundant')).toEqual(['activated']);
}

test('two open tabs of the old UI go on until they are closed, with what is typed in them; then the new UI comes', async ({ site, page, context }, info) => {
  const old = await oldUi(site, page, info.outputPath('old-ui'));
  await page.evaluate(() => caches.open('of-somebody-else'));
  await page.getByRole('button', { name: 'Approve with override' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Half a thought');
  await page.evaluate(() => Object.assign(window, { untouched: true }));
  const cache = inWorker(readBuild('dist').text('sw.js')).cache!;
  // The second tab finds the new worker, and tells it to take over.
  const second = await context.newPage();
  await second.goto(`${site.url}#/attention`);
  expect(await isOld(second)).toBe(true);
  await second.evaluate(() => Object.assign(window, { untouched: true }));
  await expect.poll(() => waitingWorker(second)).toBe(true);
  // A page that comes from the server past the old worker is the new one. It does not take over either.
  const third = await context.newPage();
  await third.goto(`${site.url}#/attention`);
  await (await context.newCDPSession(third)).send('Page.reload', { ignoreCache: true });
  await expect(third.locator('.app')).toBeVisible();
  await third.waitForTimeout(1000);
  for (const tab of [page, second]) {
    expect(await tab.evaluate(() => 'untouched' in window)).toBe(true);
    expect(await isOld(tab)).toBe(true);
  }
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue('Half a thought');
  expect(await waitingWorker(page)).toBe(true);
  expect((await cacheNames(page)).toSorted()).toEqual([cache, old, 'of-somebody-else'].toSorted());
  // All closed, one opened.
  const blank = await context.newPage();
  const changed = await workersChanged(blank);
  for (const tab of [page, second, third]) await tab.close();
  await changed();
  const next = await context.newPage();
  await blank.close();
  await next.goto(`${site.url}${START}`);
  await expect(next.locator('.app')).toBeVisible();
  await expect.poll(async () => (await cacheNames(next)).toSorted()).toEqual([cache, 'of-somebody-else'].toSorted());
  // And the new files are complete without a server.
  await installed(next);
  await site.stop();
  await next.reload();
  await expect(next.getByRole('heading', { name: 'You are out of reach' })).toBeVisible();
});

test('tabs of the old UI go on too when the saved files were deleted under them', async ({ site, page, context }, info) => {
  const dir = info.outputPath('old-ui');
  await oldUi(site, page, dir);
  await site.use(dir);
  await page.getByRole('button', { name: 'Approve with override' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Half a thought');
  const second = await context.newPage();
  await second.goto(`${site.url}#/attention`);
  for (const tab of [page, second]) {
    expect(await isOld(tab)).toBe(true);
    await tab.evaluate(() => Object.assign(window, { untouched: true }));
  }
  // The files are gone, the old worker is not. So it lets the next page come from the server: the new one.
  await page.evaluate(async () => { for (const name of await caches.keys()) await caches.delete(name); });
  await site.use('dist');
  const cache = inWorker(readBuild('dist').text('sw.js')).cache!;
  const third = await context.newPage();
  await third.goto(`${site.url}${START}`);
  await expect(third.locator('.app')).toBeVisible();
  await expect.poll(() => cacheNames(third)).toEqual([cache]);
  // It asks the new worker to take over, and so does its next load.
  await third.waitForTimeout(2500);
  await third.reload();
  await third.waitForTimeout(2500);
  for (const tab of [page, second]) {
    expect(await tab.evaluate(() => 'untouched' in window)).toBe(true);
    expect(await isOld(tab)).toBe(true);
  }
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue('Half a thought');
  expect(await waitingWorker(third)).toBe(true);
  // All closed, one opened: the new worker is in use, and nothing waits.
  const blank = await context.newPage();
  const changed = await workersChanged(blank);
  for (const tab of [page, second, third]) await tab.close();
  await changed();
  const next = await context.newPage();
  await blank.close();
  await visit(next, `${site.url}${START}`);
  await expect(next.locator('.app')).toBeVisible();
  expect(await waitingWorker(next)).toBe(false);
  await site.stop();
  await next.reload();
  await expect(next.getByRole('heading', { name: 'You are out of reach' })).toBeVisible();
});

const update = (page: Page) => page.getByRole('region', { name: 'New version' });
/** The server restarts with a new release. An open page notices, because its event stream drops. */
async function upgrade(site: import('./site.mjs').Site, dir: string): Promise<void> {
  await site.stop();
  await site.use(await release(dir, NEW_CODE));
  await site.start();
}
const released = (page: Page): Promise<string | null> => page.locator('html').getAttribute('data-release');

test('an open tab goes on with its version, keeps what is open, and changes when asked', async ({ site, page }, info) => {
  await visit(page, `${site.url}${START}`);
  const old = (await cacheNames(page))[0]!;
  await page.evaluate(() => Object.assign(window, { untouched: true }));
  await page.keyboard.press('?');
  await upgrade(site, info.outputPath('build-2'));
  await expect(update(page)).toContainText('A new dawn is ready. There is a newer NovaLit.');
  // Both are there while the new one waits, and nothing was loaded again.
  expect(await waitingWorker(page)).toBe(true);
  expect(await cacheNames(page)).toHaveLength(2);
  expect(await released(page)).toBeNull();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => 'untouched' in window)).toBe(true);
  await page.keyboard.press('Escape');
  await update(page).getByRole('button', { name: 'Let it dawn' }).click();
  await expect.poll(() => released(page).catch(() => null)).toBe('2');
  await expect.poll(() => cacheNames(page)).not.toContain(old);
  await expect(update(page)).toHaveCount(0);
  await healthy(page);
});

test('from beta 3, whose cache and key have the old name: an open tab is offered the new version, and nothing old is left', async ({ site, page }, info) => {
  site.token = 'key-of-beta-3';
  await site.use(await release(info.outputPath('beta-3'), NEW_CODE, BETA_3));
  await page.goto(`${site.url}favicon.svg`);
  await page.evaluate(() => sessionStorage.setItem('deliver.token', 'key-of-beta-3'));
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  expect(await cacheNames(page)).toEqual([expect.stringMatching(/^deliver-shell-[0-9a-f]{16}$/)]);
  // The key went to its new name, so nobody has to sign in again.
  const keys = () => page.evaluate(() => ({ ...sessionStorage }));
  expect(await keys()).toEqual({ 'novalit.token': 'key-of-beta-3' });
  await site.stop();
  await site.use('dist');
  await site.start();
  await update(page).getByRole('button', { name: 'Let it dawn' }).click();
  await expect.poll(() => released(page).catch(() => '2')).toBeNull();
  await healthy(page);
  await expect.poll(() => cacheNames(page)).toEqual([expect.stringMatching(/^novalit-shell-[0-9a-f]{16}$/)]);
  // Signing out leaves the key under no name.
  await page.evaluate(() => sessionStorage.setItem('deliver.token', 'key-of-beta-3'));
  await page.reload();
  await healthy(page);
  await page.keyboard.press('?');
  await page.getByRole('button', { name: /sign out/ }).click();
  expect(await keys()).toEqual({});
});

test('another tab that loads the new version does not touch the open one', async ({ site, page, context }, info) => {
  await visit(page, `${site.url}${START}`);
  await page.evaluate(() => Object.assign(window, { untouched: true }));
  await upgrade(site, info.outputPath('build-2'));
  await expect(update(page)).toBeVisible();
  const other = await context.newPage();
  await other.goto(`${site.url}${START}`);
  expect(await released(other)).toBe('2');
  await expect.poll(() => cacheNames(other)).toHaveLength(1);
  // It has the new version already, so it says nothing.
  await healthy(other);
  await expect(update(other)).toHaveCount(0);
  expect(await page.evaluate(() => 'untouched' in window)).toBe(true);
  await expect(update(page)).toBeVisible();
  // The new one is in use now, and there is nothing left to wait for.
  expect(await waitingWorker(page)).toBe(false);
  await update(page).getByRole('button', { name: 'Let it dawn' }).click();
  await expect.poll(() => released(page).catch(() => null)).toBe('2');
});

test('the message about a new version can be closed, and the next load has the new version', async ({ site, page }, info) => {
  await visit(page, `${site.url}${START}`);
  await upgrade(site, info.outputPath('build-2'));
  await update(page).getByRole('button', { name: 'Let this message fade' }).click();
  await expect(update(page)).toHaveCount(0);
  await page.reload();
  expect(await released(page)).toBe('2');
  await expect.poll(() => cacheNames(page)).toHaveLength(1);
});

test('a start without a connection while a new version waits: only the offline page speaks, and the new version comes after it', async ({ site, page }, info) => {
  await visit(page, `${site.url}${START}`);
  await upgrade(site, info.outputPath('build-2'));
  await expect(update(page)).toBeVisible();
  await site.stop();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'You are out of reach' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(update(page)).toHaveCount(0);
  await site.start();
  await page.getByRole('button', { name: 'Reach out again' }).click();
  await healthy(page);
  await expect(update(page)).toBeVisible();
});

test('the first visit and a visit without news say nothing about versions', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  await page.reload();
  await healthy(page);
  await page.waitForTimeout(500);
  await expect(update(page)).toHaveCount(0);
  // The browser compares the worker with the server each time, whatever its own cache says.
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.updateViaCache)).toBe('none');
});

test('one missing file: nothing is kept, and the page works without a worker', async ({ site, page }) => {
  site.missing = '/icons/512.png';
  await page.goto(`${site.url}${START}`);
  await healthy(page);
  await expect.poll(() => site.count('GET', '/icons/512.png')).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(await cachedPaths(page)).toEqual([]);
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.active))).toBe(false);
});

test('the worker never answers for the API, the event stream, a token, a write or itself', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await healthy(page);
  const before = await cachedPaths(page);
  const ask = (path: string, init: RequestInit = {}): Promise<number> => page.evaluate(async ([p, i]) => (await fetch(p as string, i as RequestInit)).status, [path, init] as const);
  const cases: [string, string, RequestInit, number][] = [
    ['GET', '/api/v1/projects', {}, 200], ['POST', '/api/v1/projects', { method: 'POST' }, 404],
    ['POST', '/', { method: 'POST' }, 404], ['PUT', '/manifest.webmanifest', { method: 'PUT' }, 404],
    ['GET', '/sw.js', { cache: 'no-store' }, 200],
    ['GET', before.find((p) => p.endsWith('.css'))!, { headers: { authorization: 'Bearer something' }, cache: 'no-store' }, 200],
  ];
  for (const [method, path, init, status] of cases) {
    for (let round = 0; round < 2; round += 1) {
      const count = site.count(method, path);
      expect(await ask(path, init), `${method} ${path}`).toBe(status);
      expect(site.count(method, path), `${method} ${path}`).toBe(count + 1);
    }
  }
  const streams = site.open().length;
  await page.evaluate(async () => {
    const abort = new AbortController();
    const response = await fetch('/api/v1/events?project=billing&since=now', { headers: { accept: 'text/event-stream' }, signal: abort.signal });
    await response.body!.getReader().read();
    Object.assign(window, { abort });
  });
  expect(site.open()).toHaveLength(streams + 1);
  expect(await cachedPaths(page)).toEqual(before);
  // Without a server they fail. Nothing from the device takes their place.
  await site.stop();
  for (const [method, path, init] of cases) expect(await ask(path, init).catch(() => 0), `${method} ${path}`).toBe(0);
});

test('files with a hash in the name come from the device; the others are asked for each time', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  const code = (await cachedPaths(page)).find((p) => p.endsWith('.js'))!;
  const [codeBefore, pageBefore] = [site.count('GET', code), site.count('GET', '/')];
  await page.evaluate((p) => fetch(p, { cache: 'no-store' }), code);
  await page.evaluate(() => fetch('/', { cache: 'no-store' }));
  expect(site.count('GET', code)).toBe(codeBefore);
  expect(site.count('GET', '/')).toBe(pageBefore + 1);
  // An answer is an answer, also a bad one.
  site.missing = '/manifest.webmanifest';
  expect(await page.evaluate(async () => (await fetch('/manifest.webmanifest', { cache: 'no-store' })).status)).toBe(404);
});

test('an answer from the server is not kept, and no other cache is read', async ({ site, page }, info) => {
  // Older than ours, so a search through all caches would find it first.
  await page.goto(`${site.url}favicon.svg`);
  await page.evaluate(async () => { await (await caches.open('of-somebody-else')).put('/manifest.webmanifest', new Response('{"name":"Wrong"}')); });
  await visit(page, `${site.url}${START}`);
  const cache = (await cacheNames(page)).find((n) => n.startsWith('novalit-shell-'))!;
  const before = await kept(page, cache, '/');
  expect(before).toContain('<div id="app">');
  // The new page comes, but its worker cannot be loaded.
  await site.use(await release(info.outputPath('build-2'), PAGE_ONLY));
  site.missing = '/sw.js';
  await page.reload();
  expect(await released(page)).toBe('2');
  expect(await kept(page, cache, '/')).toBe(before);
  await site.stop();
  expect(JSON.parse(await text(page, '/manifest.webmanifest'))).toMatchObject({ name: 'NovaLit' });
  await page.reload();
  expect(await released(page)).toBeNull();
});

test('an address with a query still starts without a connection', async ({ site, page }) => {
  await visit(page, `${site.url}${START}`);
  await site.stop();
  await page.goto(`${site.url}?from=home`);
  await expect(page.getByRole('heading', { name: 'You are out of reach' })).toBeVisible();
});

test('the browser finds nothing that stops an installation', async ({ site, page, context }) => {
  await visit(page, site.url);
  const devtools = await (context as BrowserContext).newCDPSession(page);
  const { errors, data } = await devtools.send('Page.getAppManifest');
  expect(errors).toEqual([]);
  const manifest = JSON.parse(data!) as { icons: { src: string; sizes: string; purpose: string }[] };
  expect((await devtools.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  // Android cuts the icon to a shape, so it wants one that is made for that.
  expect(manifest.icons.map((i) => i.purpose)).toContain('maskable');
  for (const { src, sizes } of manifest.icons) {
    expect(await page.evaluate(async (s) => { const b = await createImageBitmap(await (await fetch(s)).blob()); return `${b.width}x${b.height}`; }, src)).toBe(sizes);
  }
  await installed(page);
});
