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
    await page.addInitScript((t) => sessionStorage.setItem('deliver.token', t), novalit.token);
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
  await expect(page.getByRole('list', { name: 'What needs you' })).toContainText(/Export invoices as a file.*Only your yes is missing.*Invoice export.*A changed plan to read/s);
  await expect(page.locator('main')).toContainText(/Send the file.*1 of 1 check failed.*Only 40 rows are there\..*writer.*the same name did the work/s);
  await page.goto(page.url().replace('/now', '/plan/SPEC-001/1'));
  await expect(page.locator('main')).toContainText(/Export all rows.*Eclipsed.*of 4 missions have it/s);
});
test('approves the changed plan, and moves the task that stopped to it', async ({ owner: { page, open }, api, slug }) => {
  await open('plan/SPEC-001');
  await expect(page.locator('ins')).toContainText([/sorted/, /The newest comes first\./]);
  await expect(page.locator('aside')).toContainText('3 tasks would stop');
  await press(page, 'Approve revision 2');
  await expect(page.locator('.toast')).toHaveText('The changed plan counts now. 3 tasks wait for you to decide.');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Sky/ }).click();
  await page.getByRole('list', { name: 'What needs you' }).getByRole('link', { name: /Export invoices/ }).click();
  await press(page, 'Move it to revision 2');
  await expect(page.locator('main')).toContainText('Not launched yet.');
  expect(await api.getTask(slug, 'TASK-002')).toMatchObject({ state: 'OPEN', rev: 2, artifact_hash: null });
});
test('reads the work and says yes', async ({ owner: { page, open }, api, slug }) => {
  await open('task/TASK-002');
  await expect(page.locator('main')).toContainText(/The work.*exactly this fingerprint.*rows: 42/s);
  await press(page, 'Yes, I see it');
  await expect.poll(() => state(api, slug, 'TASK-002')).toBe('DELIVERED');
  const { grant } = await api.getTask(slug, 'TASK-002');
  expect(grant!.approved_by).toBeTruthy();
  await expect(page.locator('main')).toContainText(`Landed with proof and a yes from ${grant!.approved_by}`);
  await page.getByRole('link', { name: 'Record GRT-002' }).click();
  await expect(page.locator('details[open]')).toContainText('GRT-002');
  await expect(page.locator('details[open] summary')).toContainText(`landed with proof and a yes from ${grant!.approved_by}`);
  await press(page, 'Check all records');
  await expect(page.locator('main')).toContainText('No crack. All 2 landings are as they happened.');
  const saved = page.waitForEvent('download');
  await press(page, 'Save as a file');
  expect((await saved).suggestedFilename()).toBe(`deliver-${slug}.md`);
});
test('asks for a new version, which comes in while the page is open', async ({ owner: { page, open }, novalit, api, slug }) => {
  await open('task/TASK-002');
  await press(page, 'No, ask for a new version');
  await write(page, 'Sort it by date.', 'Send my no');
  await expect(page.locator('main')).toContainText(/You asked for a new version\..*Sort it by date\./s);
  await newWork(novalit, slug);
  await expect(page.locator('main')).toContainText(/Needs your eyes\..*Only your yes is missing/s);
  expect(await state(api, slug, 'TASK-002')).toBe('NEEDS_ATTENTION');
});
test('a new launch that comes in while the owner reads is not landed unseen', async ({ owner: { page, open }, novalit, api, slug }) => {
  await open('task/TASK-004');
  await press(page, 'Land without proof');
  await page.getByRole('textbox').fill('I counted them.');
  await handIn(novalit.call, slug, 'TASK-004', { text: 'Something else', status: null });
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('This task changed while you were writing.');
  await press(page, 'Back');
  await press(page, 'Look again');
  await press(page, 'Land without proof');
  await expect(page.getByRole('dialog')).toContainText('Nothing was shown');
  await write(page, 'I counted them.', 'Land without proof');
  await expect(page.locator('main')).toContainText('Landed on your word, without proof');
  expect(await state(api, slug, 'TASK-004')).toBe('DELIVERED');
});
test('rejects one and calls another off', async ({ owner: { page, open }, api, slug }) => {
  await open('task/TASK-002');
  await press(page, 'Reject it');
  await write(page, '', 'Reject it');
  await expect(page.locator('main')).toContainText('Rejected.');
  expect(await state(api, slug, 'TASK-002')).toBe('REJECTED');
  await open('task/TASK-003');
  await press(page, 'Call it off');
  await write(page, 'Not needed.', 'Call it off');
  await expect(page.locator('main')).toContainText('Called off.');
  expect(await state(api, slug, 'TASK-003')).toBe('CANCELED');
});
test('adds a beacon and turns one off', async ({ owner: { page, open }, api, slug }) => {
  await open('beacons');
  await page.getByLabel('Address').fill('https://tools.example/novalit');
  await page.getByLabel('Name of the variable').fill('HOOK_SECRET');
  await press(page, 'Add this beacon');
  await expect(page.locator('.beacons > li').filter({ hasText: 'tools.example' })).toContainText('Listening');
  await press(page, 'Turn off example.invalid');
  await press(page, 'Turn it off for good');
  await expect(page.locator('.beacons > li').filter({ hasText: 'example.invalid' })).toContainText('Silent');
  expect((await api.listWebhooks(slug)).items.map((w) => w.enabled)).toEqual([false, true]);
});
