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
