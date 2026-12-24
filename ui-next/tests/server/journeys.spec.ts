import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import { allPages } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import type { AttentionRow } from '../../src/lib/types.ts';
import { freePorts, serve, sha256, startDeliver, startSite } from './deliver.mjs';
import type { Deliver } from './deliver.mjs';
import { seedMockup } from './seed.ts';
import type { Store } from '../../src/mock/store.ts';

/** What people do with the shipped app, on a real `deliver serve` that has the data of the mockup.
 *  Every test has a server of its own, so the numbers are always those of the mockup. */
interface World { deliver: Deliver; site: string; store: Store }
const test = base.extend<{ world: World }>({
  world: async ({}, use, info) => {
    const [api, address, pagePort] = await freePorts(7528 + 8 * info.parallelIndex, 3);
    const deliver = await startDeliver(api!);
    let site: Awaited<ReturnType<typeof startSite>> | null = null;
    try {
      site = await startSite(address!, deliver.base, { serve, pagePort: pagePort! });
      await use({ deliver, site: site.url, store: await seedMockup(deliver) });
    } finally {
      site?.close();
      await deliver.remove();
    }
  },
});

/** Where the server cannot be in the state of the mockup. See seed.ts. */
const SERVER_RULE: Record<string, string> = {
  'ATN-005 TASK-005 OPEN AMBIGUITY_FLAGGED,MISSING_EVIDENCE': 'ATN-005 TASK-005 OPEN AMBIGUITY_FLAGGED',
  'TASK-008 Check refund totals: READY': 'TASK-008 Check refund totals: DRAFT',
};
const byRule = (line: string): string => SERVER_RULE[line] ?? line;

test('the server has the data of the mockup, under the same numbers', async ({ world: { deliver, store } }) => {
  const api = createServerApi({ token: () => deliver.token, onUnauthorized: () => {} }, { base: deliver.base });
  const all = new AbortController().signal;
  for (const p of store.projects) {
    const task = (t: { task_key: string; title: string; state: string }): string => `${t.task_key} ${t.title}: ${t.state}`;
    expect.soft((await allPages((o) => api.listTasks(p.slug, o), all)).map(task).sort(), p.slug).toEqual(p.tasks.map(task).map(byRule).sort());
    const review = (a: Pick<AttentionRow, 'attention_key' | 'task_key' | 'status' | 'reasons'>): string => `${a.attention_key} ${a.task_key} ${a.status} ${[...new Set(a.reasons.map((r) => r.code))].sort().join()}`;
    const reviews = [...(await api.listAttention(p.slug, 'OPEN')).items, ...(await api.listAttention(p.slug, 'RESOLVED')).items];
    expect.soft(reviews.map(review).sort(), p.slug).toEqual(p.attention.map(review).map(byRule).sort());
  }
});

const shown = (page: Page) => page.locator('main > div:not([inert])');
const heading = (page: Page) => shown(page).locator('h1');
const row = (page: Page, key: string) => shown(page).locator(`[data-row="${key}"]`);
const banner = (page: Page) => shown(page).getByRole('region', { name: 'Pending decision' });
/** The word in the top bar. A healthy connection has none. */
const word = (page: Page) => page.getByRole('banner').locator('.slot button');
const healthy = (page: Page) => expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy', { timeout: 15_000 });
const decide = (page: Page) => shown(page).getByRole('button', { name: 'Make a decision' });
/** Somebody who signed in before and knows the guide. */
async function open(page: Page, { deliver, site }: World, hash: string): Promise<void> {
  await page.addInitScript((token) => { localStorage.setItem('deliver.guide', 'seen'); sessionStorage.setItem('deliver.token', token); }, deliver.token);
  await page.goto(`${site}#/${hash}`);
  await healthy(page);
}
async function approve(page: Page): Promise<void> {
  await decide(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click();
}
const grants = async ({ deliver }: World): Promise<number> => (await deliver.call<{ stats: { by_state: Record<string, number> } }>('GET', '/projects/billing')).stats.by_state['DELIVERED'] ?? 0;

test('sign in: a wrong token is refused, the right one shows the reviews of the mockup', async ({ page, world }) => {
  await page.addInitScript(() => localStorage.setItem('deliver.guide', 'seen'));
  await page.goto(`${world.site}#/billing/attention`);
  await page.getByLabel('Access token', { exact: true }).fill('not-the-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('not accepted');
  await page.getByLabel('Access token', { exact: true }).fill(world.deliver.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await healthy(page);
  const waiting = world.store.project('billing').attention.filter((a) => a.status === 'OPEN');
  await expect(shown(page).locator('[data-row]')).toHaveCount(waiting.length);
  for (const a of waiting) await expect(row(page, a.attention_key)).toContainText(world.store.taskBundle('billing', a.task_key).title);
  await page.reload();
  await expect(shown(page).locator('[data-row]')).toHaveCount(waiting.length);
});

test('switch project: only the other project is on the page, and the session stays', async ({ page, world }) => {
  await open(page, world, 'billing/tasks');
  await expect(row(page, 'TASK-007')).toBeVisible();
  const late: string[] = [];
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Publishing/ }).click();
  await expect(row(page, 'ATN-001')).toContainText('Check the comparisons');
  page.on('request', (r) => { if (r.url().includes('/projects/billing/')) late.push(r.url()); });
  await healthy(page);
  await expect(page.getByText('Check regional refund limits')).toHaveCount(0);
  // Something happens in the project that was left: nothing on this page hears of it.
  await world.deliver.call('POST', '/projects/billing/tasks/TASK-014/ready', {});
  await world.deliver.call('POST', '/projects/editorial/tasks/TASK-006/ready', {});
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: /^Tasks/ }).click();
  await expect(row(page, 'TASK-006')).toContainText('Ready');
  await expect(page.getByText('Draft the dispute letter')).toHaveCount(0);
  expect(late).toEqual([]);
});

test('resolve a review: approved once, with a receipt that the chain accepts', async ({ page, world }) => {
  await open(page, world, 'billing/attention');
  await row(page, 'ATN-003').click();
  await approve(page);
  await expect(page.getByText('Receipt number GRT-004')).toBeVisible();
  await expect(row(page, 'ATN-003')).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: /^Records/ }).click();
  await expect(page.getByRole('article', { name: 'Receipt for Pay out large refunds' })).toContainText('Receipt number GRT-004');
  await page.getByRole('button', { name: 'Verify receipts' }).click();
  await expect(shown(page).getByText(/4 receipts/)).toBeVisible();
});

test('resolve a review whose check failed: only "Approve anyway", and only with a comment', async ({ page, world }) => {
  await open(page, world, 'billing/attention/ATN-002');
  await decide(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: 'Approve and finish' })).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Approve anyway' }).check();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'Approve anyway', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Add a comment');
  expect((await world.deliver.call('GET', '/projects/billing/attention/ATN-002'))['status']).toBe('OPEN');
  await dialog.getByLabel('Comment').fill('Known test orders.');
  await dialog.getByRole('button', { name: 'Approve anyway', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved anyway' })).toBeVisible();
  const grant = await world.deliver.call<{ mode: string; override_reasons_json: { code: string }[] }>('GET', '/projects/billing/grants/GRT-004');
  expect([grant.mode, grant.override_reasons_json.map((r) => r.code)]).toEqual(['HUMAN_OVERRIDE', ['GATE_FAILED']]);
});

test('the spec changes: the version is approved, the task pauses, and it is moved to the new version', async ({ page, world }) => {
  await open(page, world, 'billing/specs/SPEC-001');
  await shown(page).getByRole('button', { name: 'Approve this version' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('because a rule they follow has changed');
  await expect(dialog).toContainText('Pay out large refunds');
  await dialog.getByRole('button', { name: 'Approve this version' }).click();
  await expect(dialog).toContainText('From now on, agents follow version 3.');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.goto(`${world.site}#/billing/attention/ATN-003`);
  await shown(page).getByRole('button', { name: 'Update to latest spec' }).click();
  await expect(dialog).toContainText('“Refund rules”: from version 2 to version 3');
  // Without a check there is nothing to follow.
  const ticked = await dialog.getByRole('checkbox', { checked: true }).all();
  expect(ticked.length).toBe(3);
  await dialog.getByRole('button', { name: 'Update to latest spec', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const task = await world.deliver.call<{ state: string; rev: number; artifact_hash: string | null; attestations: unknown[] }>('GET', '/projects/billing/tasks/TASK-003');
  expect([task.state, task.rev, task.artifact_hash, task.attestations.length]).toEqual(['DRAFT', 3, null, 0]);
});

test('start tasks: exactly the ticked ones start, and a draft cannot be ticked', async ({ page, world }) => {
  await world.deliver.call('POST', '/projects/billing/tasks/TASK-014/ready', {});
  await open(page, world, 'billing/tasks');
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await page.getByLabel(/^Select .*TASK-014$/).check();
  await expect(page.getByLabel(/^Select .*TASK-008$/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Start 2 tasks' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start 2 tasks' }).click();
  await expect(page.getByText('Started · 2')).toBeVisible();
  await expect(page.getByText('Still waiting · 0')).toBeVisible();
  for (const [key, state] of [['TASK-007', 'DISPATCHED'], ['TASK-014', 'DISPATCHED'], ['TASK-008', 'DRAFT']] as const) {
    expect((await world.deliver.call('GET', `/projects/billing/tasks/${key}`))['state'], key).toBe(state);
  }
});

test('the submitted file: the fingerprint is that of the text shown', async ({ page, context, world }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, world, 'billing/attention/ATN-002');
  const file = shown(page).locator('.file');
  await expect(file).toContainText('Fingerprint matches the file shown');
  await expect(file).toContainText('I added the rule that stops a refund above the regional limit.');
  await file.getByRole('button', { name: 'Copy the file' }).click();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await file.getByRole('button', { name: 'Copy fingerprint of the file' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sha256(text));
  expect(text).toBe(world.store.project('billing').files['TASK-002']!.text);
  await page.goto(`${world.site}#/billing/attention/ATN-003`);
  await expect(shown(page).locator('.file')).toContainText('Showing the first 200 lines of 4,120');
});

test('the submitted file: a copy with another fingerprint blocks every approval', async ({ page, world }) => {
  await open(page, world, 'billing/attention/ATN-007');
  await expect(shown(page).locator('.ticket h2')).toHaveText('Confirm refund wording');
  await expect(shown(page).locator('.file')).toContainText('Fingerprint does not match the file shown');
  await expect(shown(page).locator('.file')).toContainText('within 30 working days');
  await expect(page.getByText('You cannot approve this. The file shown is not the one that was handed in.')).toBeVisible();
  await shown(page).locator('.ticket footer button').first().click();
  const dialog = page.getByRole('dialog');
  for (const option of await dialog.getByRole('radio', { name: /^Approve/ }).all()) await expect(option).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Ask for changes' }).check();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'Ask for changes' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await world.deliver.call('GET', '/projects/billing/tasks/TASK-011'))['state']).toBe('IN_PROGRESS');
});

test('a lost reply: "Check again" finds out that the decision was saved', async ({ page, world }) => {
  await open(page, world, 'billing/attention/ATN-003');
  const before = await grants(world);
  let sent = 0;
  // The review cannot be read either until somebody presses the button, so the page cannot find out by itself.
  await page.evaluate(() => document.addEventListener('click', (e) => { if ((e.target as Element).textContent === 'Check again') document.body.dataset['asked'] = 'yes'; }, true));
  const asked = () => page.evaluate(() => document.body.dataset['asked'] === 'yes');
  await page.route('**/attention/ATN-003', async (route) => (sent && !(await asked()) ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'Internal error' } } }) : route.continue()));
  await page.route('**/ATN-003/resolve', async (route) => {
    sent += 1;
    await route.fetch();
    await route.abort();
  });
  await approve(page);
  await expect(banner(page)).toContainText('don’t know yet if your decision was saved');
  await expect(banner(page)).toContainText('The review could not be read again');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toBeDisabled();
  await banner(page).getByRole('button', { name: 'Check again' }).click();
  await expect(banner(page)).toContainText('Decision confirmed.');
  expect([sent, await grants(world)]).toEqual([1, before + 1]);
});

test('a lost request: "Check again" says that nothing was saved, and sending again uses the same key', async ({ page, world }) => {
  await open(page, world, 'billing/attention/ATN-003');
  const before = await grants(world);
  const keys: (string | undefined)[] = [];
  await page.route('**/ATN-003/resolve', (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    return keys.length === 1 ? route.abort() : route.continue();
  });
  await approve(page);
  await expect(banner(page)).toContainText('don’t know yet if your decision was saved');
  await healthy(page);
  await banner(page).getByRole('button', { name: 'Check again' }).click();
  await expect(banner(page).getByRole('button', { name: 'Check again' })).toBeEnabled();
  await expect(banner(page)).toContainText('don’t know yet if your decision was saved');
  // Nothing is sent by itself.
  await page.waitForTimeout(500);
  expect([keys.length, await grants(world)]).toEqual([1, before]);
  await banner(page).getByRole('button', { name: 'Send again' }).click();
  await expect(banner(page)).toHaveCount(0);
  expect(keys).toEqual([expect.stringMatching(/^web-/), keys[0]]);
  expect(await grants(world)).toBe(before + 1);
});

test('offline, then back: the page can be read, nothing can be decided, and what was missed is there', async ({ page, world }) => {
  await open(page, world, 'billing/attention/ATN-003');
  await world.deliver.stop();
  await expect(word(page)).toHaveText('Reconnecting…');
  await expect(word(page)).toHaveText('Offline');
  await expect(shown(page).locator('.ticket h2')).toHaveText('Pay out large refunds');
  await expect(decide(page)).toBeDisabled();
  await expect(page.getByText('You are offline. This works when you are back.')).toBeVisible();
  let sent = 0;
  page.on('request', (r) => { if (r.method() !== 'GET') sent += 1; });
  await decide(page).click({ force: true }).catch(() => null);
  expect(sent).toBe(0);
  await world.deliver.start();
  // Before the page is back, somebody else decides another review.
  await world.deliver.call('POST', '/projects/billing/attention/ATN-004/resolve', { decision: 'APPROVE', confirm: true });
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await healthy(page);
  await expect(decide(page)).toBeEnabled();
  await page.goto(`${world.site}#/billing/attention`);
  await expect(row(page, 'ATN-003')).toBeVisible();
  await expect(row(page, 'ATN-004')).toHaveCount(0);
});
