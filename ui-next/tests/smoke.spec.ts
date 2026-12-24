import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, heading, live, row, set, signedIn, token } from './helpers.ts';

async function approve(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click();
}

test('sign-in refuses a bad token, keeps a good one across a reload', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  await page.getByLabel('Access token', { exact: true }).fill('expired');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('not accepted');
  expect(await token(page)).toBeNull();
  await page.getByLabel('Access token', { exact: true }).fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await live(page);
  await page.reload();
  await live(page);
  await expect(heading(page)).toContainText('Review');
});

test('a 401 clears the token and asks to sign in, then returns to the same page', async ({ page }) => {
  await signedIn(page, 'billing/pulse');
  await live(page);
  await set(page, { next401: true });
  await page.evaluate(() => window.mock.store.finishRunning('billing', true));
  await expect(page.getByText('Your session ended')).toBeVisible();
  expect(await token(page)).toBeNull();
  await page.getByLabel('Access token', { exact: true }).fill('again');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(heading(page)).toHaveText('Overview');
});

test('switching project keeps the session and shows only the new project', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Publishing/ }).click();
  await expect(row(page, 'ATN-001')).toContainText('Check the comparisons');
  await expect(page.getByText('Check regional refund limits')).toHaveCount(0);
  await live(page);
  expect(await token(page)).toBe('demo');
});

test('an empty database is not a sign-out', async ({ page }) => {
  await signedIn(page, '', `${FAST}&scenario=empty-db`);
  await expect(heading(page)).toHaveText('No projects yet');
  await expect(page.getByLabel('Access token', { exact: true })).toHaveCount(0);
  expect(await token(page)).toBe('demo');
});

test('a decision resolves its item and leaves a receipt', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await row(page, 'ATN-003').click();
  await approve(page);
  await expect(page.getByRole('status').filter({ hasText: 'GRT-004' })).toContainText('Approved by you');
  await expect(row(page, 'ATN-003')).toHaveCount(0);
  await expect(heading(page)).toContainText('7');
  await page.getByRole('link', { name: /Records/ }).click();
  await expect(page.getByRole('article', { name: 'Receipt for Pay out large refunds' })).toContainText('Receipt number GRT-004');
});

test('an override is never preselected and needs a comment', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-002');
  await live(page);
  await page.getByRole('button', { name: 'Make a decision' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: 'Approve and finish' })).toBeDisabled();
  await expect(dialog.getByRole('radio', { name: 'Approve anyway' })).not.toBeChecked();
  await dialog.getByRole('radio', { name: 'Approve anyway' }).check();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'Approve anyway', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Add a comment');
  await dialog.getByLabel('Comment').fill('Known test orders.');
  await dialog.getByRole('button', { name: 'Approve anyway', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved anyway' })).toBeVisible();
});

test('update to latest spec links the task to the approved revision', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-001');
  await live(page);
  await page.getByRole('button', { name: 'Update to latest spec' }).click();
  await expect(page.getByText('“Refund rules”: from version 1 to version 2')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Update to latest spec', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto(`/?${FAST}#/billing/attention`);
  const task = await page.evaluate(() => window.mock.store.taskBundle('billing', 'TASK-001'));
  expect([task.state, task.rev, task.attestations.length]).toEqual(['DRAFT', 2, 0]);
});

test('a conflict stays in the dialog with its cause', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { writeFault: 'conflict' });
  await approve(page);
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Someone changed this first');
});

test('a lost request leaves a pending banner; sending again applies it once', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { writeFault: 'lost-request' });
  await approve(page);
  const banner = page.locator('[data-pane="billing/attention/ATN-003"]').getByRole('region', { name: 'Pending decision' });
  await expect(banner).toContainText('don’t know yet if your decision was saved');
  await banner.getByRole('button', { name: 'Send again' }).click();
  await expect(banner).toHaveCount(0);
  expect(await page.evaluate(() => window.mock.store.project('billing').grants.length)).toBe(4);
});

test('a lost reply is recognised as saved', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { writeFault: 'lost-reply' });
  await approve(page);
  await expect(page.locator('[data-pane="billing/attention/ATN-003"]').getByText('Decision confirmed.')).toBeVisible();
});

test('a confirmation closes when the item changes underneath it', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await page.getByRole('button', { name: 'Make a decision' }).click();
  await page.evaluate(() => window.mock.store.decideElsewhere('billing', 'ATN-003'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('changed while you were reviewing')).toBeVisible();
});

test('dispatch reports started and waiting tasks apart, and keeps the waiting one selected', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await page.getByLabel(/^Select .*TASK-008$/).check();
  await page.getByRole('button', { name: 'Start 2 tasks' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start 2 tasks' }).click();
  await expect(page.getByText('Started · 1')).toBeVisible();
  await expect(page.getByText('waiting for “Retire paper vouchers” (task number TASK-009)')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByLabel(/^Select .*TASK-008$/)).toBeChecked();
});

test('the skeleton waits 150 ms, shows under latency, and the list lands in the same place', async ({ page }) => {
  await signedIn(page, 'billing/pulse');
  await live(page);
  await set(page, { latency: 60 });
  // The page's own clock, so a busy machine cannot make 60 ms longer than 150.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      const state = document.querySelector('[data-pane$="/specs"] [data-skeleton]')?.getAttribute('data-skeleton');
      if (state && seen.at(-1) !== state) seen.push(state);
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
    location.hash = '#/editorial/specs';
  });
  const title = page.getByRole('heading', { name: 'Launch Guide' });
  await expect(async () => {
    await page.clock.runFor(10);
    await expect(title).toBeVisible({ timeout: 1 });
  }).toPass({ intervals: [1] });
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['waiting']);
  await page.clock.resume();

  await set(page, { latency: 1500 });
  await page.evaluate(() => { location.hash = '#/billing/attention'; });
  const skeleton = page.locator('[data-pane="billing/attention"] [data-skeleton="shown"]');
  await expect(skeleton).toBeVisible();
  // The new page slides 6px while it arrives; measure when it has settled.
  await page.waitForTimeout(250);
  const before = await skeleton.locator('.cards').boundingBox();
  const reserved = await skeleton.locator('.item').first().evaluate((e) => e.getBoundingClientRect().height);
  await expect(row(page, 'ATN-001')).toBeVisible();
  await page.waitForTimeout(250);
  const after = await page.locator('[data-pane="billing/attention"] ul.cards').boundingBox();
  expect(after?.y).toBe(before?.y);
  // Every reserved row is as high as the row that replaces it.
  const heights = await page.locator('[data-pane="billing/attention"] ul.cards li').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.max(...heights.map((h) => Math.abs(h - reserved)))).toBeLessThan(2);
});

test('a live event keeps scroll, focus and an open row', async ({ page }) => {
  await signedIn(page, 'billing/ledger/events', `${FAST}&scenario=large`);
  await live(page);
  const target = page.locator('.audit details').filter({ has: page.locator('.event') }).nth(20);
  await target.locator('summary').first().click();
  await target.getByText('Show exact record').click();
  const id = (await target.locator('pre').textContent()) ?? '';
  expect(id).toContain('event_id');
  await target.locator('summary').first().focus();
  await page.waitForTimeout(300);
  const top = () => page.evaluate(() => document.activeElement?.getBoundingClientRect().top ?? -1);
  const before = await top();
  await page.evaluate(() => window.mock.store.finishRunning('billing', true));
  await expect(page.locator('.audit summary').first()).toContainText('Task completed');
  const open = page.locator('.audit details[open]');
  // The entry and the exact record inside it.
  await expect(open).toHaveCount(2);
  expect(await open.locator('pre').textContent()).toBe(id);
  await expect(open.locator('summary').first()).toBeFocused();
  expect(Math.abs((await top()) - before)).toBeLessThan(2);
});

test('back returns to the same scroll position and focuses the row', async ({ page }) => {
  await signedIn(page, 'billing/tasks', `${FAST}&scenario=large`);
  await live(page);
  const item = row(page, 'TASK-120');
  await item.scrollIntoViewIfNeeded();
  const pane = page.locator('[data-pane="billing/tasks"]');
  const before = await pane.evaluate((e) => e.scrollTop);
  expect(before).toBeGreaterThan(1000);
  await item.click();
  await page.getByRole('button', { name: 'Back to Tasks' }).click();
  await expect(item).toBeFocused();
  expect(await pane.evaluate((e) => e.scrollTop)).toBe(before);
});

test('offline keeps the data, blocks writes, and reconnects', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { offline: true });
  await expect(page.getByText(/Offline: you can read what is saved, but you cannot decide until you are back\. This is how it was today at/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make a decision' })).toBeDisabled();
  await set(page, { offline: false });
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await live(page);
  await expect(page.getByRole('button', { name: 'Make a decision' })).toBeEnabled();
});

test('a failed refresh keeps old data under a message, and Try again clears it', async ({ page }) => {
  await signedIn(page, 'emergency/tasks');
  await live(page);
  await page.evaluate(() => { window.mock.controls.setScenario('failing'); window.mock.store.finishRunning('emergency', true); });
  await expect(page.getByText('This page may be out of date.').first()).toBeVisible();
  await expect(row(page, 'TASK-001')).toBeVisible();
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('This page may be out of date.')).toHaveCount(0);
  await live(page);
});

test('page changes animate, and reduced motion removes that', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const count = () => page.evaluate(async () => {
    let most = 0;
    location.hash = location.hash.includes('tasks') ? '#/billing/attention' : '#/billing/tasks';
    for (let i = 0; i < 8; i += 1) {
      await new Promise(requestAnimationFrame);
      most = Math.max(most, document.getAnimations().filter((a) => a.playState === 'running').length);
    }
    return most;
  });
  expect(await count()).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await count()).toBe(0);
  await expect(page.locator('main h1')).toHaveCount(1);
});

test('a dialog returns focus to the control that opened it', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const opener = page.getByRole('button', { name: 'Switch project' });
  await opener.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(opener).toBeFocused();
});

for (const width of [360, 390, 412, 768, 820, 1280, 1440]) {
  test(`no sideways scroll, 44px targets and a whole dock at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signedIn(page, 'billing/attention/ATN-009');
    await live(page);
    for (const hash of ['billing/attention/ATN-009', 'billing/attention', 'billing/specs', 'billing/tasks', 'billing/ledger', 'billing/ledger/webhooks', 'billing/pulse']) {
      await page.evaluate((h) => { location.hash = `#/${h}`; }, hash);
      await page.waitForTimeout(350);
      const bad = await page.evaluate(() => {
        const wide = [...document.querySelectorAll('.pane, .app')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `wide ${e.className}`);
        const small = [...document.querySelectorAll<HTMLElement>('button, select, input, summary, a[href]')].flatMap((e) => {
          if (e.closest('[inert]') || !e.checkVisibility()) return [];
          const box = (e.matches('input[type=checkbox]') ? (e.closest('label') ?? e) : e).getBoundingClientRect();
          return box.height && (box.height < 43.5 || box.width < 43.5) ? [`small ${e.textContent?.trim()} ${Math.round(box.width)}x${Math.round(box.height)}`] : [];
        });
        const dock = [...document.querySelectorAll<HTMLElement>('.ticket footer')].filter((e) => !e.closest('[inert]')).flatMap((e) =>
          [...e.children].filter((c) => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().bottom > innerHeight).map((c) => `dock ${c.textContent}`));
        return [...wide, ...small, ...dock];
      });
      expect(bad, hash).toEqual([]);
    }
  });
}

test('nothing is requested from another host', async ({ page }) => {
  const foreign: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1:7502/') && !r.url().startsWith('blob:')) foreign.push(r.url()); });
  await signedIn(page, 'billing/pulse');
  await live(page);
  await page.getByRole('button', { name: 'Export report' }).click();
  await expect(page.getByRole('link', { name: 'Download the report' })).toBeVisible();
  expect(foreign).toEqual([]);
});
