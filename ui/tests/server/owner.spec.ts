import type { Page } from '@playwright/test';
import type { Api } from '../../src/lib/api.ts';
import type { NovaLit } from './novalit.mjs';
import { TEXT, expect, handIn, test as base } from './fixtures.ts';

/** Everything the owner can do, in the files that ship, on the real server. */
interface Owner {
  open(hash: string): Promise<void>;
  page: Page;
}
const test = base.extend<{ owner: Owner }>({
  owner: async ({ page, novalit, site, slug }, use) => {
    const broken: string[] = [];
    page.on('pageerror', (e) => broken.push(e.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((t) => sessionStorage.setItem('novalit.token', t), novalit.token);
    await use({
      page,
      open: async (hash) => {
        await page.goto(`${site}#/${slug}/${hash}`);
        await expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
      },
    });
    expect(broken).toEqual([]);
  },
});
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const write = async (page: Page, words: string, send: string): Promise<void> => {
  await page.getByRole('dialog').getByRole('textbox').fill(words);
  await page.getByRole('dialog').getByRole('button', { name: send }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};
const state = async (api: Api, slug: string, key: string) => (await api.getTask(slug, key)).state;
const newWork = ({ call }: NovaLit, slug: string) => handIn(call, slug, 'TASK-002', { text: `${TEXT}new\n` });

test('the sky and one plan tell what is so', async ({ owner: { page, open } }) => {
  await open('now');
  await expect(page.locator('main section.needs')).toContainText(/Export invoices as a file.*You opened the file, and it reads well.*Look.*Invoice export.*This star wants to change\. You decide\..*Read/s);
  await expect(page.locator('main')).toContainText(/Send the file.*Eclipsed: All rows are exported/s);
  await page.goto(page.url().replace('/now', '/plan/SPEC-001/1'));
  await expect(page.locator('main')).toContainText(/Export all rows.*Eclipsed: Only 40 rows are there\..*of 4 probes found it/s);
  await expect(page.locator('main')).toContainText(/Eclipsed: Only 40 rows are there\. Signal from writer, the same name that did the work, launch \w+, for Send the file/s);
});
test('approves the changed plan, and moves the task that stopped to it', async ({ owner: { page, open }, api, slug }) => {
  await open('plan/SPEC-001');
  await expect(page.locator('ins')).toContainText([/sorted/, /The newest comes first\./]);
  await expect(page.locator('aside')).toContainText('3 probes would lose the way');
  await press(page, 'Ignite cycle 2');
  await expect(page.locator('.toast')).toHaveText('The star changed. 3 probes wait for you to decide.');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Sky/ }).click();
  await page.locator('main section.needs').getByRole('link', { name: /Export invoices/ }).click();
  await press(page, 'Send it to cycle 2');
  await expect(page.locator('main')).toContainText('Still on the ground.');
  expect(await api.getTask(slug, 'TASK-002')).toMatchObject({ state: 'OPEN', rev: 2, artifact_hash: null });
});
test('reads the work and says yes', async ({ owner: { page, open }, api, slug }) => {
  await open('task/TASK-002');
  await expect(page.locator('main')).toContainText(/What came back.*exactly this spectrum.*rows: 42/s);
  await press(page, 'I see it, give it light');
  await expect.poll(() => state(api, slug, 'TASK-002')).toBe('DELIVERED');
  const { grant } = await api.getTask(slug, 'TASK-002');
  expect(grant!.approved_by).toBeTruthy();
  await expect(page.locator('main')).toContainText(`Crossed with all its light and a yes from ${grant!.approved_by}`);
  await page.getByRole('link', { name: 'See it there, GRT-002' }).click();
  await expect(page.locator('details[open]')).toContainText('GRT-002');
  await expect(page.locator('details[open] summary')).toContainText(`crossed with all its light and a yes from ${grant!.approved_by}`);
  await press(page, 'Look for cracks');
  await expect(page.locator('main')).toContainText('No crack. All 2 crossings are as they happened.');
  const saved = page.waitForEvent('download');
  await press(page, 'Take the past with you');
  expect((await saved).suggestedFilename()).toBe(`novalit-${slug}.md`);
});
test('asks for a new version, which comes in while the page is open', async ({ owner: { page, open }, novalit, api, slug }) => {
  await open('task/TASK-002');
  await press(page, 'Still dark, launch again');
  await write(page, 'Sort it by date.', 'Launch again');
  await expect(page.locator('main')).toContainText(/You asked for a new launch\..*Sort it by date\./s);
  await newWork(novalit, slug);
  await expect(page.locator('main')).toContainText(/Waits for your eyes\..*Only your eyes can light this/s);
  expect(await state(api, slug, 'TASK-002')).toBe('NEEDS_ATTENTION');
});
test('a new launch that comes in while the owner reads is not landed unseen', async ({ owner: { page, open }, novalit, api, slug }) => {
  await open('task/TASK-004');
  await press(page, 'Let it cross in the dark');
  await page.getByRole('textbox').fill('I counted them.');
  await handIn(novalit.call, slug, 'TASK-004', { text: 'Something else', status: null });
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('This probe moved while you were writing.');
  await press(page, 'Turn back');
  await press(page, 'Look again');
  await press(page, 'Let it cross in the dark');
  await expect(page.getByRole('dialog')).toContainText('Never shown');
  await write(page, 'I counted them.', 'Let it cross in the dark');
  await expect(page.locator('main')).toContainText('Crossed on your word, in the dark');
  expect(await state(api, slug, 'TASK-004')).toBe('DELIVERED');
});
test('rejects one and calls another off', async ({ owner: { page, open }, api, slug }) => {
  await open('task/TASK-002');
  await press(page, 'Let it burn up');
  await write(page, '', 'Let it burn up');
  await expect(page.locator('main')).toContainText('Burned up.');
  expect(await state(api, slug, 'TASK-002')).toBe('REJECTED');
  await open('task/TASK-003');
  await press(page, 'Let it drift');
  await write(page, 'Not needed.', 'Let it drift');
  await expect(page.locator('main')).toContainText('Adrift, nobody waits for it.');
  expect(await state(api, slug, 'TASK-003')).toBe('CANCELED');
});
test('adds a beacon and turns one off', async ({ owner: { page, open }, api, slug }) => {
  await open('beacons');
  await page.getByLabel('Address').fill('https://tools.example/novalit');
  await page.getByLabel('Name of the variable').fill('HOOK_SECRET');
  await press(page, 'Light this beacon');
  await expect(page.locator('.beacons > li').filter({ hasText: 'tools.example' })).toContainText('Listening');
  await press(page, 'Silence it, example.invalid');
  await press(page, 'Silence it forever');
  await expect(page.locator('.beacons > li').filter({ hasText: 'example.invalid' })).toContainText('Silent');
  expect((await api.listWebhooks(slug)).items.map((w) => w.enabled)).toEqual([false, true]);
});
