import { LOOKS_DIFFERENT } from '../node.mjs';
import { expect, needs, sha256, test } from './fixtures.ts';

/** The files that ship, in a browser, with the real server behind them. */
test('the app signs in and shows what waits, with every answer from the real server', async ({ page, deliver, site, slug }) => {
  const broken: string[] = [];
  page.on('pageerror', (e) => broken.push(e.message));
  await page.addInitScript(() => localStorage.setItem('deliver.guide', 'seen'));
  await page.goto(`${site}#/${slug}/attention`);
  await page.locator('#token').fill('not-the-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('That token was not accepted.');
  await page.locator('#token').fill(deliver.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('[data-row]')).toHaveCount(2);
  await page.locator('[data-row]').first().click();
  await expect(page.locator('.ticket')).toBeVisible();
  await page.goto(`${site}#/${slug}/tasks/TASK-001`);
  await expect(page.locator('main > div:not([inert]) .ticket h2')).toHaveText('Write the header');
  await page.goto(`${site}#/${slug}/ledger`);
  await expect(page.getByRole('article', { name: 'Receipt for Write the header' })).toBeVisible();
  expect(broken).toEqual([]);
});
for (const withText of [false, true]) test(`the whole way: live, a new file arrives ${withText ? 'with its text' : 'without its text'}, a person approves it, and the receipt is there`, async ({ page, deliver, site, slug }) => {
  needs('A1 task titles and check states on rows', 'A4 history and stream from now', ...(withText ? ['A3 text of the submitted file'] as const : []));
  // Not live means that the server lacks a part. The rest would only wait.
  test.setTimeout(20_000);
  const at = `/projects/${slug}`;
  await page.addInitScript((token) => { localStorage.setItem('deliver.guide', 'seen'); sessionStorage.setItem('deliver.token', token); }, deliver.token);
  await page.goto(`${site}#/${slug}/attention`);
  await expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy', { timeout: 3000 });
  await expect(page.locator('[data-row]').filter({ hasText: 'Export invoices as a file' })).toHaveCount(1);
  // Meanwhile somebody sends the task back, and the agent hands in a new file with its text.
  const { items } = await deliver.call<{ items: { attention_key: string; task_key: string }[] }>('GET', `${at}/attention?status=OPEN`);
  await deliver.call('POST', `${at}/attention/${items.find((a) => a.task_key === 'TASK-002')!.attention_key}/resolve`, { decision: 'REQUEST_REVISION', confirm: true });
  await expect(page.locator('[data-row]')).toHaveCount(1);
  const text = 'Invoice export\nrows: 43\n';
  await deliver.call('POST', `${at}/tasks/TASK-002/claim`, { agent_name: 'writer' }).catch(() => null);
  await deliver.call('POST', `${at}/tasks/TASK-002/artifact`, { artifact_uri: 'billing://artifacts/invoice-export.txt', artifact_hash: sha256(text), ...(withText ? { artifact_text: text } : {}) });
  await deliver.call('POST', `${at}/tasks/TASK-002/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(text), status: 'PASS' });
  await page.locator('[data-row]').filter({ hasText: 'Export invoices as a file' }).click();
  await expect(page.locator('.file')).toContainText(withText ? 'rows: 43' : 'No copy of this file was handed in');
  await page.locator('.ticket footer button.primary').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'Approve and finish' }).click();
  await expect(page.getByText('Receipt number GRT-002')).toBeVisible();
  await page.goto(`${site}#/${slug}/ledger`);
  await expect(page.getByRole('article', { name: 'Receipt for Export invoices as a file' })).toBeVisible();
});

for (const what of ['changes', 'breaks'] as const) test(`a decision gets lost and then the file ${what}: it cannot be sent again`, async ({ page, deliver, site, slug }) => {
  needs('A1 task titles and check states on rows', 'A3 text of the submitted file', 'A4 history and stream from now');
  const at = `/projects/${slug}/tasks/TASK-002`;
  const handIn = async (text: string): Promise<void> => {
    await deliver.call('POST', `${at}/artifact`, { artifact_uri: 'out/rows.txt', artifact_hash: sha256(text), artifact_text: text });
    await deliver.call('POST', `${at}/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(text), status: 'PASS' });
  };
  /** The server takes a new file only after somebody sent the task back. The new file gets a new review. */
  const again = async (text: string): Promise<void> => {
    const { items } = await deliver.call<{ items: { attention_key: string; task_key: string }[] }>('GET', `/projects/${slug}/attention?status=OPEN`);
    await deliver.call('POST', `/projects/${slug}/attention/${items.find((a) => a.task_key === 'TASK-002')!.attention_key}/resolve`, { decision: 'REQUEST_REVISION', confirm: true });
    await deliver.call('POST', `${at}/claim`, { agent_name: 'writer' }).catch(() => null);
    await handIn(text);
  };
  await again('rows: 43\n');
  await page.addInitScript((token) => { localStorage.setItem('deliver.guide', 'seen'); sessionStorage.setItem('deliver.token', token); }, deliver.token);
  await page.goto(`${site}#/${slug}/attention`);
  await page.locator('[data-row]').filter({ hasText: 'Export invoices as a file' }).click();
  await expect(page.locator('.file')).toContainText('rows: 43');
  let sent = 0;
  await page.route('**/resolve', (route) => { sent += 1; return route.abort(); });
  await page.locator('.ticket footer button.primary').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('textbox').fill('My note');
  await dialog.getByRole('button', { name: 'Approve and finish' }).click();
  const banner = page.locator('main > div:not([inert])').getByRole('region', { name: 'Pending decision' });
  await expect(banner).toBeVisible();
  // The review is read again a moment after the request got lost.
  await page.waitForTimeout(400);
  await expect(banner.getByRole('button', { name: 'Send again' })).toBeEnabled();
  if (what === 'changes') {
    await again('rows: 44\n');
    await expect(banner).toContainText('Somebody decided this before you.');
    await expect(banner.getByRole('button', { name: 'Send again' })).toHaveCount(0);
    expect(sent).toBe(1);
    await banner.getByRole('button', { name: 'OK' }).click();
    await page.goto(`${site}#/${slug}/attention`);
    await page.locator('[data-row]').filter({ hasText: 'Export invoices as a file' }).click();
    await expect(page.locator('.file')).toContainText('rows: 44');
    return;
  } else {
    deliver.breakCopy(slug, 'TASK-002', 'rows: 99\n');
    await banner.getByRole('button', { name: 'Send again' }).click();
    await expect(banner).toContainText('Somebody or something changed the stored copy. Do not approve it.');
  }
  expect(sent).toBe(1);
  await banner.getByRole('button', { name: 'Review it again' }).click();
  await expect(page.locator('.file')).toContainText('rows: 99');
  await expect(page.getByText('You cannot approve this.')).toBeVisible();
});

test('a file that looks different from what it says: marks, the first lines, and all 400 of them from the real server', async ({ page, deliver, site, slug }) => {
  needs('A1 task titles and check states on rows', 'A3 text of the submitted file', 'A4 history and stream from now');
  const at = `/projects/${slug}`;
  const { items } = await deliver.call<{ items: { attention_key: string; task_key: string }[] }>('GET', `${at}/attention?status=OPEN`);
  await deliver.call('POST', `${at}/attention/${items.find((a) => a.task_key === 'TASK-002')!.attention_key}/resolve`, { decision: 'REQUEST_REVISION', confirm: true });
  await deliver.call('POST', `${at}/tasks/TASK-002/claim`, { agent_name: 'writer' }).catch(() => null);
  await deliver.call('POST', `${at}/tasks/TASK-002/artifact`, { artifact_uri: 'out/p\u0430yee.txt', artifact_hash: sha256(LOOKS_DIFFERENT), artifact_text: LOOKS_DIFFERENT, summary: 'All \u202egood.' });
  await deliver.call('POST', `${at}/tasks/TASK-002/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(LOOKS_DIFFERENT), status: 'PASS' });
  const refused: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) refused.push(m.text()); });
  await page.addInitScript((token) => { localStorage.setItem('deliver.guide', 'seen'); sessionStorage.setItem('deliver.token', token); }, deliver.token);
  await page.goto(`${site}#/${slug}/attention`);
  await page.locator('[data-row]').filter({ hasText: 'Export invoices as a file' }).click();
  const file = page.locator('.file');
  const names = ['Hidden character that changes the reading direction', 'Hidden character', 'The letter “\u0430” is from another alphabet: Cyrillic'];
  for (const name of names) await expect(file.locator('pre').getByRole('img', { name, exact: true })).toBeVisible();
  await expect(page.locator('.ticket footer')).toContainText('Only the first 12 of 400 lines are shown.');
  await page.locator('.ticket footer button.primary').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('button', { name: 'Approve and finish' })).toBeVisible();
  await expect(dialog.locator('footer')).toContainText('Only the first 12 of 400 lines are shown.');
  await dialog.getByRole('button', { name: 'See all lines' }).click();
  await expect(file.locator('pre .line')).toHaveCount(400);
  await expect(page.locator('.ticket footer')).not.toContainText('lines are shown');
  // Exactly what was handed in, with only marks added.
  expect(await file.locator('pre').evaluate((e) => e.textContent)).toBe(LOOKS_DIFFERENT);
  // The history has the words of the agent, as the server returned them.
  await page.goto(`${site}#/${slug}/ledger/events?q=${encodeURIComponent('good')}`);
  await page.locator('details:has(.event) > summary').first().click();
  await page.getByText('Show exact record').first().click();
  await expect(page.locator('figure').getByRole('img', { name: names[0]!, exact: true })).toBeVisible();
  expect(refused).toEqual([]);
});
