import { expect, test } from '@playwright/test';
import { readBuild } from './build.mjs';
import { SHIPPED_SITE as ORIGIN } from './node.mjs';

/** About the files that ship, in `dist/`. Every other browser test uses the build with the mock. */
const shipped = () => readBuild('dist');
const TEXT = /\.(html|js|css|webmanifest|svg)$/;
/** Words that only the practice build may have. The second build proves that they would be found. */
const PRACTICE = [/demo/i, /mock/i, /made[- ]up/i, /just looking/i, /sessionStorage\.getItem\("seeded/, /forgetPosition|writeFault/, /Cut the connection once/];

test('no practice data, panel, token or word is in the shipped files', () => {
  const build = shipped();
  for (const path of build.names.filter((n) => TEXT.test(n))) {
    for (const word of PRACTICE) expect(build.text(path).match(word)?.[0], `${path} has ${word}`).toBeUndefined();
    expect(path).not.toMatch(/demo|mock/i);
  }
});
test("Svelte's messages for developers are not in the shipped files", () => {
  const build = shipped();
  for (const path of build.names.filter((n) => n.endsWith('.js'))) expect(build.text(path), path).not.toContain('%c[svelte]');
});
test('the search for practice words finds them in the build that has them', () => {
  const build = readBuild('dist-mock');
  const all = build.names.filter((n) => TEXT.test(n)).map((n) => build.text(n)).join('\n');
  for (const word of PRACTICE.filter((w) => !w.source.includes('seeded'))) expect(all).toMatch(word);
});
test('the manifest lists every file, with the right hash, size and packed forms', () => {
  const build = shipped();
  const { csp, files } = build.manifest;
  expect(csp).toBe('strict');
  expect(files.map((f) => f.path)).toEqual(files.map((f) => f.path).toSorted());
  expect(build.names).toEqual(['manifest.json', ...files.flatMap((f) => [f.path, `${f.path}.br`, `${f.path}.gz`])].sort());
  for (const { path, sha256, size, cache, br, gzip } of files) {
    expect(path).toMatch(/\.(html|js|css|webmanifest|png|svg|ico|woff2)$/);
    expect(build.describe(path)).toEqual({ sha256, size });
    expect(build.describe(`${path}.br`)).toEqual(br);
    expect(build.describe(`${path}.gz`)).toEqual(gzip);
    expect(build.same(path)).toBe(true);
    // Kept for ever only under a name that changes with the content.
    expect(cache).toBe(/^assets\/.+-[A-Z2-7]{8}\.(js|css|woff2)$/.test(path) ? 'immutable' : 'revalidate');
  }
  for (const path of ['index.html', 'manifest.webmanifest']) expect(files.map((f) => f.path)).toContain(path);
  const icons = (JSON.parse(build.text('manifest.webmanifest')) as { icons: { src: string }[] }).icons;
  for (const { src } of icons) expect(files.map((f) => `/${f.path}`)).toContain(src);
});
test('the page has no inline script or style, so the strict policy can be on', () => {
  const html = shipped().text('index.html');
  expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
  for (const [tag] of html.matchAll(/<script[^>]*>/g)) expect(tag).toContain('src="./assets/');
  expect(html.match(/<script/g)).toHaveLength(1);
});
test('the shipped app starts under the strict policy, asks its own server, and offers only the token form', async ({ page }) => {
  const broken: string[] = [];
  const asked: string[] = [];
  page.on('pageerror', (e) => broken.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) broken.push(m.text()); });
  await page.route('**/api/**', (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: 'missing or invalid token', details: {} } } });
  });
  const answer = await page.goto(`${ORIGIN}/`);
  expect(answer?.headers()['content-security-policy']).toContain("style-src 'self';");
  await expect(page.getByLabel('Your key, the access token')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Just looking?' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open the sky' })).toHaveClass(/primary/);
  await expect(page.getByText('Made-up sky', { exact: true })).toHaveCount(0);
  expect(asked).toContain('/api/v1/projects');
  expect(await page.evaluate(() => 'mock' in window)).toBe(false);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe('rgb(9, 9, 8)');
  await page.keyboard.press('Alt+D');
  await expect(page.getByText('Mock controls')).toHaveCount(0);
  expect(broken).toEqual([]);
});
