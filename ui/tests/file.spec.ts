import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, live, signedIn } from './helpers.ts';

/** Round 4: the submitted file in a review, a task and a receipt. */
const file = (page: Page) => page.locator('main > div:not([inert]) .file');
const open = async (page: Page, hash: string, query = FAST): Promise<void> => {
  await page.goto('about:blank');
  await signedIn(page, hash, query);
  await live(page);
};

test('the agent speaks first, then come the facts, the fingerprint and the content', async ({ page }) => {
  await open(page, 'billing/attention/ATN-001');
  const text = await file(page).innerText();
  const order = ['What the agent says it did', 'File name', 'Size', 'Kind', 'Fingerprint of the file', 'Approving this review approves exactly this version. If the file changes, earlier approvals stop counting.', 'Stored at', 'Fingerprint matches the file shown', 'The file exactly as it was submitted'];
  const at = order.map((part) => text.indexOf(part));
  expect(at.every((n) => n >= 0), String(at)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});

test('every kind of file has a fitting preview', async ({ page }) => {
  for (const [key, name, coloured, kind] of [
    ['ATN-001', 'refund-limits.json', true, 'JSON'], ['ATN-002', 'refund-limit-rule.ts', true, 'TypeScript'], ['ATN-004', 'partial-refunds.md', null, 'Markdown'],
  ] as const) {
    await open(page, `billing/attention/${key}`);
    await expect(file(page)).toContainText(name);
    await expect(file(page)).toContainText(kind);
    await expect(file(page).locator('figure')).toHaveCount(1);
    if (coloured) expect(await file(page).locator('figure pre span').count(), key).toBeGreaterThan(5);
    // Shown as text, never turned into a page.
    await expect(file(page).locator('figure :is(h1, h2, ul, img, iframe, script)')).toHaveCount(0);
  }
  await open(page, 'billing/attention/ATN-008');
  await expect(file(page).locator('figure')).toHaveCount(0);
  await expect(file(page)).toContainText(/This file is an? .* and cannot be previewed here/);
  await expect(file(page)).toContainText('Fingerprint of the file');
  await open(page, 'billing/tasks/TASK-006');
  await page.getByText('The submitted file', { exact: true }).click();
  await expect(file(page)).toContainText('This file is a PDF and cannot be previewed here');
});

test('a long file shows its first 200 lines and says so', async ({ page }) => {
  await open(page, 'billing/attention/ATN-003');
  await expect(file(page)).toContainText('Showing the first 200 lines of 4,120');
  await file(page).getByRole('button', { name: 'Show the first 200 lines' }).click();
  await expect(file(page).locator('figure .line')).toHaveCount(200);
});

test('the fingerprint is the real SHA-256 of the text shown', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const read = async (key: string): Promise<[string, string]> => {
    await open(page, `billing/attention/${key}`);
    await file(page).getByRole('button', { name: 'Copy the file' }).click();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    await file(page).getByRole('button', { name: 'Copy fingerprint of the file' }).click();
    const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [[...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join(''), await page.evaluate(() => navigator.clipboard.readText())];
  };
  const [good, named] = await read('ATN-002');
  expect(good).toBe(named);
  const [other, expected] = await read('ATN-007');
  expect(other).not.toBe(expected);
});

test('a file that does not match blocks every approval, with the reason beside it', async ({ page }) => {
  await open(page, 'billing/attention/ATN-007');
  await expect(file(page)).toContainText('Fingerprint does not match the file shown');
  await expect(file(page)).not.toContainText('Fingerprint matches the file shown');
  await expect(page.getByText('You cannot approve this. The file shown is not the one that was handed in.')).toBeVisible();
  await page.locator('.ticket footer button').first().click();
  const dialog = page.getByRole('dialog');
  for (const option of await dialog.getByRole('radio', { name: /^Approve/ }).all()) await expect(option).toBeDisabled();
  await expect(dialog).toContainText('The file shown is not the one that was handed in.');
  await expect(dialog.getByRole('radio', { name: 'Ask for changes' })).toBeEnabled();
  // The server says no as well.
  const refused = await page.evaluate(() => {
    try {
      window.mock.store.resolve('billing', 'ATN-007', { decision: 'APPROVE', comment: 'x', override: true } as never);
      return 'accepted';
    } catch (e) {
      return String(e);
    }
  });
  expect(refused).not.toBe('accepted');
});

test('the dev panel scenario makes every readable file differ', async ({ page }) => {
  await open(page, 'billing/attention/ATN-003', `${FAST}&scenario=mismatch`);
  await expect(file(page)).toContainText('Fingerprint does not match the file shown');
});

test('only a web address can be opened', async ({ page }) => {
  await open(page, 'billing/attention/ATN-005');
  const link = file(page).getByRole('link', { name: /Open/ });
  await expect(link).toHaveAttribute('href', 'https://files.example.org/billing/midnight-cutoff.txt');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await open(page, 'billing/attention/ATN-002');
  await expect(file(page)).toContainText('It is not a web page, so a browser cannot open it.');
  await expect(file(page).getByRole('link')).toHaveCount(0);
  await expect(page.locator('a[href^="billing:"]')).toHaveCount(0);
});

test('a changed file links to the results that stopped counting', async ({ page }) => {
  await open(page, 'billing/attention/ATN-002');
  await expect(file(page)).toContainText(/Changed since the check of .*stopped counting/);
  await file(page).getByRole('button', { name: 'See earlier results' }).click();
  const earlier = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Earlier results' }) }).last();
  await expect(earlier).toHaveAttribute('open', '');
  await expect(earlier.locator('summary').first()).toBeInViewport();
});

test('a receipt shows the exact file it counts for', async ({ page }) => {
  await open(page, 'billing/ledger?task=TASK-010');
  await page.locator('summary', { hasText: 'Receipt details' }).click();
  await page.getByText('The submitted file', { exact: true }).click();
  await expect(file(page)).toContainText('This receipt counts for exactly this version of the file.');
});
