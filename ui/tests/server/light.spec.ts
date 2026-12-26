import type { Page } from '@playwright/test';
import type { NovaLit } from './novalit.mjs';
import { TEXT, expect, handIn, sha256, test as base } from './fixtures.ts';

/** The window that shows what somebody saw, in the files that ship, on the real server. */
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
interface Sky {
  open(hash: string): Promise<void>;
  /** Every request for light, in order. */
  asked: string[];
}
const test = base.extend<{ sky: Sky }>({
  sky: async ({ page, novalit, site, slug }, use) => {
    const broken: string[] = [];
    const asked: string[] = [];
    page.on('pageerror', (e) => broken.push(e.message));
    page.on('dialog', (d) => { broken.push('a script ran'); void d.dismiss(); });
    page.on('request', (r) => { const { pathname } = new URL(r.url()); if (pathname.endsWith('/light')) asked.push(pathname); });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((t) => sessionStorage.setItem('novalit.token', t), novalit.token);
    await use({
      asked,
      open: async (hash) => {
        await page.goto(`${site}#/${slug}/${hash}`);
        await expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
      },
    });
    expect(broken).toEqual([]);
  },
});
/** Work for TASK-003, and one result for it. */
async function result({ call }: NovaLit, slug: string, body: object): Promise<void> {
  await handIn(call, slug, 'TASK-003', { status: null });
  await call('POST', `/projects/${slug}/tasks/TASK-003/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(TEXT), status: 'PASS', attestor: 'reader', ...body });
}
const look = (page: Page, name: RegExp) => page.locator('main').getByRole('button', { name }).click();
const seen = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const FACTS = new RegExp(`Seen by.*reader.*It left.*From launch\\s*${sha256(TEXT)}`, 's');

test('AC-136 from a probe: the text that was seen, with everything about it', async ({ page, novalit, sky, slug }) => {
  await result(novalit, slug, { light: { text: '42 of 42 rows\n  all there' }, summary: 'I counted them.', evidence_uri: 'https://ci.example/run/7' });
  await sky.open('task/TASK-003');
  await look(page, /^See the light: All rows are exported/);
  const window_ = seen(page, 'The light');
  await expect(window_.getByRole('group', { name: 'What was seen' })).toHaveText('42 of 42 rows\n  all there');
  await expect(window_).toContainText(/All rows are exported.*I counted them\./s);
  await expect(window_).toContainText(FACTS);
  await expect(window_.getByRole('link')).toHaveAttribute('href', 'https://ci.example/run/7');
});
test('AC-136 from a planet of a star: a failed result is a shadow', async ({ page, sky }) => {
  await sky.open('plan/SPEC-001/1');
  await page.locator('details.planet summary').first().click();
  await page.getByText('Look at them').click();
  await look(page, /^See the shadow: All rows are exported/);
  await expect(seen(page, 'The shadow').getByRole('group', { name: 'What was seen' })).toHaveText('40 rows exported');
  await expect(seen(page, 'The shadow')).toContainText(/All rows are exported.*Only 40 rows are there\..*Seen by.*writer, the same name that did the work/s);
});
test('AC-136 without light the window says that nothing was kept, and asks for nothing', async ({ page, novalit, sky, slug }) => {
  await result(novalit, slug, { status: 'FAIL', summary: 'It looked wrong.' });
  await sky.open('task/TASK-003');
  await look(page, /^Only words: All rows are exported/);
  await expect(seen(page, 'No light was kept')).toContainText(/There is nothing to see\..*It looked wrong\./s);
  await expect(seen(page, 'No light was kept')).toContainText(FACTS);
  expect(sky.asked).toEqual([]);
});
test('AC-137 a text with HTML and hidden characters is only text, and nothing of it stays on the device', async ({ page, novalit, sky, slug }) => {
  const evil = '<script>alert(1)</script>\n<img src=x onerror="alert(2)">\nexe.\u202egpj\n\u001b[31mred\u001b[0m\n';
  await result(novalit, slug, { light: { text: evil } });
  await sky.open('task/TASK-003');
  await expect(page.getByRole('button', { name: /^See the light/ })).toBeVisible();
  expect(sky.asked).toEqual([]);
  await look(page, /^See the light/);
  const text = page.getByRole('group', { name: 'What was seen' });
  await expect(text).toBeVisible();
  // Every character is there, and none of them became an element.
  expect(await text.evaluate((e) => e.textContent)).toBe(evil);
  await expect(text.locator('script, img')).toHaveCount(0);
  await expect(text.getByRole('img', { name: 'Hidden character that changes the reading direction' })).toHaveCount(1);
  await expect(text.getByRole('img', { name: 'Hidden character', exact: true })).toHaveCount(2);
  expect(sky.asked).toEqual([`/api/v1/projects/${slug}/results/ATT-004/light`]);
  const kept = await page.evaluate(async () => {
    const all = [JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
    for (const name of await caches.keys()) { const cache = await caches.open(name); for (const request of await cache.keys()) all.push(request.url, await (await cache.match(request))!.text()); }
    return all.join('\n');
  });
  expect(kept).not.toContain('onerror="alert(2)"');
  expect(kept).not.toContain('/light');
});
test('AC-137 a picture is loaded only when the window opens', async ({ page, novalit, sky, slug }) => {
  await result(novalit, slug, { light: { picture_base64: PICTURE }, summary: 'One dot.' });
  await sky.open('task/TASK-003');
  await expect(page.getByRole('button', { name: /^See the light/ })).toBeVisible();
  expect(sky.asked).toEqual([]);
  await look(page, /^See the light/);
  const picture = seen(page, 'The light').getByRole('img', { name: 'What was seen. One dot.' });
  await expect(picture).toHaveAttribute('src', `data:image/png;base64,${PICTURE}`);
  // The content policy lets it in, and it is a picture.
  await expect.poll(() => picture.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(1);
  expect(sky.asked).toHaveLength(1);
});
