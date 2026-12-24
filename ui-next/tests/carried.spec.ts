import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, heading, live, row, set, signedIn } from './helpers.ts';

/** What the old UI proved about decisions, lists and live data, and the tests of the mockup do not.
 *  See docs/ui-test-mapping.md. */
const DESK = { width: 1280, height: 800 };
const shown = (page: Page) => page.locator('main > div:not([inert])');
const dialog = (page: Page) => page.getByRole('dialog');
const ticket = (page: Page) => shown(page).locator('.ticket h2');
const decide = (page: Page) => shown(page).getByRole('button', { name: 'Make a decision' });
const rows = (page: Page) => shown(page).locator('ul.cards [data-row]').evaluateAll((all) => all.map((e) => e.getAttribute('data-row') ?? ''));
const written = (page: Page) => page.evaluate(() => window.mock.store.project('billing').events.length);
/** A colleague closes these reviews. */
const elsewhere = (page: Page, ...keys: string[]) => page.evaluate((all) => { for (const key of all) window.mock.store.decideElsewhere('billing', key); }, keys);
const saved = (page: Page) => page.evaluate(() => new Promise<{ slug: string; rows: { key: string; title: string; state: string }[] }[]>((resolve) => {
  const request = indexedDB.open('deliver-summaries', 1);
  request.onsuccess = () => {
    const db = request.result;
    const all = db.transaction('summaries').objectStore('summaries').getAll();
    all.onsuccess = () => { db.close(); resolve(all.result); };
  };
}));
/** Reads that start from now on wait until `release`. */
const hold = (page: Page) => page.evaluate(() => {
  let release = (): void => {};
  window.mock.controls.gate = new Promise((done) => { release = done; });
  Object.assign(window, { release });
});
const later = (page: Page) => page.evaluate(() => { window.mock.controls.gate = null; });
const release = (page: Page) => page.evaluate(() => { window.mock.controls.gate = null; (window as unknown as { release: () => void }).release(); });

// ---- decisions

test('a task on an older version can be updated or stopped, nothing else', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-001');
  await live(page);
  await expect(shown(page).locator('.ticket footer button')).toHaveText(['Stop this task', 'Update to latest spec']);
  await page.getByRole('button', { name: 'Stop this task' }).click();
  // Straight to that one decision, without a way to the others.
  await expect(dialog(page).getByRole('radio')).toHaveCount(0);
  await expect(dialog(page).locator('footer button')).toHaveText(['Not now', 'Stop this task']);
});

test('updating to the latest spec needs at least one check', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-001');
  await live(page);
  const before = await written(page);
  await page.getByRole('button', { name: 'Update to latest spec' }).click();
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(3);
  for (const box of await dialog(page).getByRole('checkbox').all()) await box.uncheck();
  await dialog(page).getByRole('button', { name: 'Update to latest spec', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Tick at least one check.');
  expect(await written(page)).toBe(before);
});

test('a window about a spec closes when that spec changes, and stays when something else does', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-001');
  await live(page);
  await page.getByRole('button', { name: 'Update to latest spec' }).click();
  await expect(dialog(page)).toContainText('from version 1 to version 2');
  await elsewhere(page, 'ATN-004');
  await expect(page.locator('nav a').first()).toContainText('7');
  await expect(dialog(page)).toContainText('from version 1 to version 2');
  await page.evaluate(() => { window.mock.store.approveSpec('billing', 'SPEC-001', 3, null); });
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText('changed while you were reviewing')).toBeVisible();
});

test('a review that got worse without an event: the server refuses, and the window says so', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await decide(page).click();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await page.evaluate(() => { window.mock.store.project('billing').attention.find((a) => a.attention_key === 'ATN-003')!.reasons.push({ code: 'GATE_FAILED', detail: 'One order failed.' }); });
  await dialog(page).getByRole('button', { name: 'Approve and finish' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('A check failed.');
  expect(await page.evaluate(() => window.mock.store.taskBundle('billing', 'TASK-003').state)).toBe('NEEDS_ATTENTION');
});

test('"Approve anyway" lists the open points of now, each once', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-002');
  await live(page);
  await page.evaluate(() => { const { store } = window.mock; store.pause(store.project('billing'), 'TASK-002', [{ code: 'STALE_EVIDENCE', detail: 'The file changed after the last check ran.' }, { code: 'GATE_FAILED', detail: 'Two of 48 test orders were paid back above the regional limit.' }]); });
  await expect(shown(page).locator('.pause')).toContainText('The file changed after the last check ran.');
  await decide(page).click();
  await dialog(page).getByRole('radio', { name: 'Approve anyway' }).check();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  const points = dialog(page).locator('.reasons li');
  await expect(points).toHaveCount(2);
  await expect(points.filter({ hasText: 'Two of 48 test orders' })).toHaveCount(1);
  await expect(points.filter({ hasText: 'The file changed after the last check ran.' })).toHaveCount(1);
});

test('stopping a task needs a reason and keeps what the checks said before', async ({ page }) => {
  await signedIn(page, 'billing/tasks/TASK-002');
  await live(page);
  await shown(page).getByText(/^Earlier results \(\d+\)$/).click();
  await expect(shown(page).locator('.earlier')).toContainText('They do not count any more.');
  await page.getByRole('button', { name: 'Stop this task' }).click();
  await dialog(page).getByRole('button', { name: 'Stop this task' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Write a reason first');
  await dialog(page).getByLabel('Reason').fill('No longer sold.');
  await dialog(page).getByRole('button', { name: 'Stop this task' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'is now: Stopped' })).toBeVisible();
  await expect(shown(page).getByRole('button', { name: 'Stop this task' })).toHaveCount(0);
  expect(await page.evaluate(() => window.mock.store.project('billing').events.filter((e) => e.type === 'task.canceled').at(-1)?.payload['reason'])).toBe('No longer sold.');
});

// ---- specs, records and overview

test('a draft is compared with the version before it, rule by rule', async ({ page }) => {
  await signedIn(page, 'billing/specs/SPEC-001');
  await live(page);
  await expect(heading(page)).toContainText('Specs');
  const rule = (name: string) => shown(page).getByRole('article', { name });
  await expect(rule('Original payment method').locator('.stamp')).toHaveText('Same as before');
  await expect(rule('Refund limit').locator('.stamp')).toHaveText('Changed');
  await expect(rule('Old paper vouchers').locator('.stamp')).toHaveText('Removed in this draft');
});

test('the version before cannot be read: the page says so and calls nothing new', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await page.evaluate(() => {
    const { store, refusal } = window.mock;
    const read = store.specDetail.bind(store);
    store.specDetail = (slug, key, rev) => { if (rev === 2) throw refusal('INTERNAL_ERROR', 500); return read(slug, key, rev); };
    location.hash = '#/billing/specs/SPEC-001';
  });
  await expect(shown(page)).toContainText('Could not load version 2');
  await expect(shown(page).locator('.requirements .stamp')).toHaveCount(0);
});

test('a reference is found by a word, opens to read only, and Escape goes back to the list', async ({ page }) => {
  await signedIn(page, 'billing/specs/references');
  await live(page);
  await page.getByLabel('Search references').fill('disputes');
  const links = shown(page).getByRole('region', { name: 'References' }).getByRole('link');
  await expect(links).toHaveCount(1);
  await links.first().click();
  await expect(dialog(page)).toContainText('An answer to a dispute must reach the card network within ten days');
  await expect(dialog(page).locator('input, textarea, select, [contenteditable]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(links.first()).toBeFocused();
});

test('verifying the receipts says how many are good, and names the one that was changed', async ({ page }) => {
  await signedIn(page, 'billing/ledger');
  await live(page);
  await page.getByRole('button', { name: 'Verify receipts' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('All good. 3 receipts verified.');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.mock.store.tamper('billing'));
  await page.getByRole('button', { name: 'Verify receipts' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('was changed after it was made');
  await expect(dialog(page).getByRole('status')).toContainText('GRT-001');
});

test('messages: send the waiting ones, the failed ones, turn it off after asking, and never show the key', async ({ page }) => {
  await signedIn(page, 'billing/ledger/webhooks');
  await live(page);
  const counts = () => page.evaluate(() => { const all = window.mock.store.project('billing').outbox; return ['PENDING', 'DEAD'].map((s) => all.filter((o) => o.status === s).length); });
  const start = await counts();
  expect(start.every((n) => n > 0)).toBe(true);
  await page.getByRole('button', { name: 'Send waiting now' }).click();
  await dialog(page).getByRole('button', { name: 'Send waiting messages' }).click();
  await expect.poll(counts).toEqual([0, start[1]]);
  await page.getByRole('button', { name: 'Send failed again' }).click();
  await dialog(page).getByRole('button', { name: 'Send failed messages again' }).click();
  await expect.poll(counts).toEqual([0, 0]);
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Keep it on' }).click();
  expect(await page.evaluate(() => window.mock.store.project('billing').webhooks[0]!.enabled)).toBe(true);
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Turn off this notification' }).click();
  await expect(page.getByRole('button', { name: 'Turn off', exact: true })).toHaveCount(0);
  await expect(shown(page)).toContainText('Set. Every message is marked with it');
  await expect(page.locator('body')).not.toContainText('DELIVER_BILLING_HOOK');
});

test('Overview: the four numbers are those of the project and lead to their lists, and the report is whole', async ({ page }) => {
  await signedIn(page, 'billing/pulse');
  await live(page);
  const { open, ready, busy, done } = await page.evaluate(() => {
    const p = window.mock.store.project('billing');
    const count = (...states: string[]) => p.tasks.filter((t) => states.includes(t.state)).length;
    return { open: p.attention.filter((a) => a.status === 'OPEN').length, ready: count('READY'), busy: count('DISPATCHED', 'IN_PROGRESS', 'SUBMITTED', 'EVALUATING'), done: count('DELIVERED') };
  });
  await expect(shown(page).locator('.tiles a')).toHaveText([`Needs review${open}`, `Ready to start${ready}`, `In progress${busy}`, `Completed${done}`]);
  await expect(page.getByRole('button', { name: /^System: / })).toBeVisible();
  await page.getByRole('button', { name: 'Export report' }).click();
  const text = await page.evaluate(() => window.mock.store.exportMarkdown('billing'));
  const link = page.getByRole('link', { name: 'Download the report' });
  const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const bytes: number[] = [];
  for await (const part of await file.createReadStream()) bytes.push(...(part as Uint8Array));
  expect([file.suggestedFilename(), new TextDecoder().decode(Uint8Array.from(bytes))]).toEqual(['billing-report.md', text]);
  await page.keyboard.press('Escape');
  await shown(page).locator('.tiles a').nth(1).click();
  await expect(shown(page).locator('ul.cards [data-row]')).toHaveCount(ready);
});

// ---- lists

test('the search looks through the whole list, also what the server sent on later pages', async ({ page }) => {
  await signedIn(page, 'billing/tasks', `${FAST}&scenario=large`);
  await live(page);
  const last = await page.evaluate(() => { const { tasks } = window.mock.store.project('billing'); return { n: tasks.length, key: tasks.at(-1)!.task_key }; });
  expect(last.n).toBeGreaterThan(200);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByLabel('Search by name or number').fill(last.key);
  await expect(row(page, last.key)).toBeVisible();
  await expect(shown(page).locator('ul.cards [data-row]')).toHaveCount(1);
});

test('ticked tasks stay ticked while the list is filtered', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByLabel('Search by name or number').fill('vouchers');
  await expect(row(page, 'TASK-007')).toHaveCount(0);
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).first().click();
  await expect(page.getByLabel(/^Select .*TASK-007$/)).toBeChecked();
});

test('another project starts clean: no ticks, no filter, no window', async ({ page }) => {
  await signedIn(page, 'billing/tasks?state=READY');
  await live(page);
  await page.getByLabel(/^Select .*TASK-007$/).check();
  await page.getByRole('button', { name: 'Switch project' }).click();
  await dialog(page).getByRole('button', { name: /Publishing/ }).click();
  await expect(row(page, 'ATN-001')).toContainText('Check the comparisons');
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('link', { name: /^Tasks/ }).click();
  await expect(row(page, 'TASK-001')).toBeVisible();
  await expect(shown(page).locator('ul.cards [data-row]')).toHaveCount(6);
  await expect(shown(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(page.getByText(/\d selected/)).toHaveCount(0);
});

test('Back goes through the destinations in the order they were visited', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  for (const name of ['Specs', 'Tasks', 'Records', 'Overview']) {
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(heading(page)).toContainText(name);
  }
  for (const name of ['Records', 'Tasks', 'Specs', 'Review']) {
    await page.goBack();
    await expect(heading(page)).toContainText(name);
    await expect(page.locator('nav a[aria-current=page] .name')).toHaveText(name);
  }
});

test('Back from a task keeps the filter of the list', async ({ page }) => {
  await signedIn(page, 'billing/tasks?state=READY');
  await live(page);
  await row(page, 'TASK-007').click();
  await expect(ticket(page)).toHaveText('Write the payout report');
  await page.goBack();
  await expect(row(page, 'TASK-007')).toBeFocused();
  expect(await rows(page)).toEqual(['TASK-007', 'TASK-008']);
});

test('the first review leaves: the others keep their order, and the focus stays on its row', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const before = await rows(page);
  await row(page, before[2]!).focus();
  await elsewhere(page, before[0]!);
  await expect(row(page, before[0]!)).toHaveCount(0);
  expect(await rows(page)).toEqual(before.slice(1));
  await expect(row(page, before[2]!)).toBeFocused();
});

/** The last review becomes the most urgent one. */
const overtake = async (page: Page): Promise<string[]> => {
  const before = await rows(page);
  const last = before.at(-1)!;
  await page.evaluate((key) => {
    const { store } = window.mock;
    const p = store.project('billing');
    store.pause(p, p.attention.find((a) => a.attention_key === key)!.task_key, [{ code: 'SPEC_DRIFT', detail: 'This task follows an older version.' }]);
  }, last);
  await expect.poll(async () => (await rows(page)).indexOf(last)).toBeLessThan(2);
  expect((await rows(page)).filter((key) => key !== last)).toEqual(before.slice(0, -1));
  return before;
};

test('another review becomes more urgent: the list is in its new order, and the focus stays on its row', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const [, , mine] = await rows(page);
  await row(page, mine!).focus();
  await overtake(page);
  await expect(row(page, mine!)).toBeFocused();
});

/** A known gap, here and in the mockup: the browser drops the focus when its own row is moved in the
 *  page. The design (v1.1 section 6) says that a live event never does that. When this passes, the run gets red and the mark must go. */
test.fail('the review with the focus becomes more urgent: the focus goes with it', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  const mine = (await rows(page)).at(-1)!;
  await row(page, mine).focus();
  await overtake(page);
  await expect(row(page, mine)).toBeFocused();
});

test('a task leaves a filtered list: the others keep their order and the focus', async ({ page }) => {
  await signedIn(page, 'billing/tasks?state=READY');
  await live(page);
  await row(page, 'TASK-008').focus();
  await page.evaluate(() => { window.mock.store.dispatch('billing', ['TASK-007']); });
  await expect(row(page, 'TASK-007')).toHaveCount(0);
  expect(await rows(page)).toEqual(['TASK-008']);
  await expect(row(page, 'TASK-008')).toBeFocused();
});

test.describe('on a wide screen', () => {
  test.use({ viewport: DESK });

  test('the first review is open beside the list, and a search without a match closes it', async ({ page }) => {
    await signedIn(page, 'billing/attention');
    await live(page);
    await expect(ticket(page)).toHaveText('Check regional refund limits');
    await page.getByRole('button', { name: 'Search' }).click();
    const search = page.getByLabel('Search by name or number');
    await search.fill('zebra');
    await expect(page.getByText('Nothing matches your search.')).toBeVisible();
    await expect(ticket(page)).toHaveCount(0);
    await search.fill('midnight');
    await expect(ticket(page)).toHaveText('Set midnight cutoff');
    await page.getByRole('button', { name: 'Clear' }).click();
    await expect(shown(page).locator('ul.cards [data-row]')).toHaveCount(8);
    await expect(ticket(page)).toHaveCount(1);
  });

  test('the last review is decided by somebody else: no old detail stays, and a new one opens by itself', async ({ page }) => {
    await signedIn(page, 'editorial/attention');
    await live(page);
    await expect(ticket(page)).toHaveText('Check the comparisons');
    await page.evaluate(() => { window.mock.store.decideElsewhere('editorial', 'ATN-001'); });
    await expect(page.getByRole('heading', { name: 'Nothing is waiting for you' })).toBeVisible();
    await expect(ticket(page)).toHaveCount(0);
    await page.evaluate(() => { window.mock.store.finishRunning('editorial', false); });
    await expect(ticket(page)).toHaveText('Write chapter two');
  });

  test('a review that somebody opened is decided by somebody else: it says so and offers no decision', async ({ page }) => {
    await signedIn(page, 'billing/attention/ATN-002');
    await live(page);
    await expect(decide(page)).toBeEnabled();
    await elsewhere(page, 'ATN-002');
    await expect(row(page, 'ATN-002')).toHaveCount(0);
    await expect(shown(page).locator('.ticket .identity .stamp')).toHaveText('Stopped');
    await expect(decide(page)).toHaveCount(0);
  });

  test('an open detail and the focus in it survive what happens elsewhere', async ({ page }) => {
    await signedIn(page, 'billing/attention/ATN-003');
    await live(page);
    await decide(page).focus();
    await elsewhere(page, 'ATN-001');
    await expect(row(page, 'ATN-001')).toHaveCount(0);
    await expect(ticket(page)).toHaveText('Pay out large refunds');
    await expect(decide(page)).toBeFocused();
  });

  test('list and detail appear and go exactly at 1024', async ({ page }) => {
    await page.setViewportSize({ width: 1023, height: 800 });
    for (const [hash, key, title] of [['billing/attention', 'ATN-001', 'Check regional refund limits'], ['billing/tasks', 'TASK-001', 'Check regional refund limits']] as const) {
      await signedIn(page, hash);
      await live(page);
      await expect(row(page, key)).toBeVisible();
      await expect(ticket(page)).toHaveCount(0);
      await page.setViewportSize({ width: 1024, height: 800 });
      await expect(ticket(page)).toHaveText(title);
      const [list, side] = await Promise.all([shown(page).locator('.master').boundingBox(), shown(page).locator('.side').boundingBox()]);
      expect(side!.x).toBeGreaterThanOrEqual(list!.x + list!.width);
      await page.setViewportSize({ width: 1023, height: 800 });
      await expect(ticket(page)).toHaveCount(0);
      await expect(row(page, key)).toBeVisible();
    }
  });

  test('a late answer for the task before never takes the place of the open one', async ({ page }) => {
    await signedIn(page, 'billing/tasks/TASK-001');
    await live(page);
    await hold(page);
    await row(page, 'TASK-002').click();
    await later(page);
    await row(page, 'TASK-003').click();
    await expect(shown(page).locator('.proof').first()).toBeVisible();
    await release(page);
    await page.waitForTimeout(300);
    await expect(ticket(page)).toHaveText('Pay out large refunds');
    await expect(shown(page).getByRole('link', { name: 'Go to the decision' })).toHaveAttribute('href', /ATN-003/);
  });
});

for (const width of [390, 820, 1280]) {
  test(`long names, file names and stamps are never cut off at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signedIn(page, 'billing/tasks');
    await live(page);
    for (const hash of ['billing/tasks', 'billing/tasks/TASK-016', 'billing/attention/ATN-006', 'billing/ledger']) {
      await page.evaluate((h) => { location.hash = `#/${h}`; }, hash);
      await expect(page.locator('main > div:not([inert]) :is(.stamp, .ticket h2)').filter({ visible: true }).first()).toBeVisible();
      await page.waitForTimeout(300);
      const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main > div:not([inert]) :is(.stamp, h2, h3, strong, .mono, code)')].filter((e) => {
        if (e.closest('[inert]') || !e.checkVisibility()) return false;
        // Every letter is inside each box that hides what does not fit.
        const range = document.createRange();
        range.selectNodeContents(e);
        const text = range.getBoundingClientRect();
        for (let at: Element | null = e; at && !at.matches('.pane, main'); at = at.parentElement) {
          const hides = getComputedStyle(at).overflowX;
          const box = at.getBoundingClientRect();
          if (hides !== 'visible' && hides !== 'auto' && hides !== 'scroll' && (text.right > box.right + 1 || text.left < box.left - 1)) return true;
        }
        return text.right > innerWidth + 1;
      }).map((e) => e.textContent));
      expect.soft(cut, hash).toEqual([]);
    }
  });
}

// ---- live data

test('back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await hold(page);
  await page.evaluate(() => window.mock.controls.drop());
  await expect.poll(() => page.evaluate(() => window.mock.controls.starts.length)).toBe(2);
  await page.waitForTimeout(200);
  await expect(decide(page)).toBeDisabled();
  await elsewhere(page, 'ATN-004');
  await page.waitForTimeout(200);
  await expect(decide(page)).toBeDisabled();
  await release(page);
  await live(page);
  await expect(decide(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Back to Review' }).click();
  await expect(row(page, 'ATN-004')).toHaveCount(0);
});

test('a decision without an answer waits too: "Send again" is off until the page is up to date, and then works once', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await set(page, { writeFault: 'lost-request' });
  await decide(page).click();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await dialog(page).getByRole('button', { name: 'Approve and finish' }).click();
  const again = shown(page).getByRole('region', { name: 'Pending decision' }).getByRole('button', { name: 'Send again' });
  await expect(again).toBeEnabled();
  await hold(page);
  await page.evaluate(() => window.mock.controls.drop());
  await expect.poll(() => page.evaluate(() => window.mock.controls.starts.length)).toBe(2);
  await page.waitForTimeout(200);
  await expect(again).toBeDisabled();
  await release(page);
  await live(page);
  const receipts = () => page.evaluate(() => window.mock.store.project('billing').grants.length);
  expect(await receipts()).toBe(3);
  await again.click();
  await expect(shown(page).getByRole('region', { name: 'Pending decision' })).toHaveCount(0);
  expect(await receipts()).toBe(4);
});

test('new tries come after 1, 2, 4, 8, 15 and then every 30 seconds', async ({ page }) => {
  await page.clock.install();
  await signedIn(page, 'billing/attention');
  await live(page);
  await page.clock.pauseAt(Date.now() + 60_000);
  await set(page, { offline: true });
  const tries = () => page.evaluate(() => window.mock.controls.starts.length);
  for (const [i, seconds] of [1, 2, 4, 8, 15, 30, 30].entries()) {
    // A try needs a moment to fail: 40 ms here.
    await page.clock.runFor(seconds * 1000 - 50);
    expect(await tries(), `before ${seconds} s`).toBe(1 + i);
    await page.clock.runFor(90);
    expect(await tries(), `after ${seconds} s`).toBe(2 + i);
  }
});

test('an event that comes twice is used once', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  const again = await page.evaluate(async () => {
    const { store, controls } = window.mock;
    const subscribe = store.subscribe.bind(store);
    let send: Parameters<typeof store.subscribe>[0] = () => {};
    store.subscribe = (fn) => { send = fn; return subscribe(fn); };
    controls.drop();
    const tries = controls.starts.length;
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    while (controls.starts.length === tries || document.querySelector<HTMLElement>('.app')?.dataset['connection'] !== 'healthy') await pause(50);
    let reads = 0;
    const view = store.viewTask.bind(store);
    store.viewTask = (...a) => { reads += 1; return view(...a); };
    store.dispatch('billing', ['TASK-007']);
    await pause(400);
    const first = reads;
    reads = 0;
    // The last one again, and one from long ago.
    const { events } = store.project('billing');
    send(events.at(-1)!);
    send(events[3]!);
    await pause(400);
    return [first > 0, reads];
  });
  expect(again).toEqual([true, 0]);
});

test('the token is refused: the page signs out and forgets the lists that it had saved', async ({ page }) => {
  await signedIn(page, 'billing/tasks', `${FAST}&auth=0`);
  await page.evaluate(() => sessionStorage.removeItem('deliver.token'));
  await page.reload();
  await live(page);
  await expect.poll(async () => (await saved(page)).length).toBe(1);
  const [copy] = await saved(page);
  // Names and states, nothing else.
  expect([...new Set(copy!.rows.flatMap((r) => Object.keys(r)))].sort()).toEqual(['key', 'state', 'title']);
  await page.evaluate(() => { window.mock.controls.requireToken = true; window.mock.controls.drop(); });
  await expect(page.getByLabel('Access token', { exact: true })).toBeVisible();
  await expect.poll(() => saved(page)).toEqual([]);
});

test('started offline with a saved list: it says so, and the real page takes its place when the server is back', async ({ page }) => {
  await signedIn(page, 'billing/tasks', `${FAST}&auth=0`);
  await page.evaluate(() => sessionStorage.removeItem('deliver.token'));
  await page.reload();
  await live(page);
  await expect.poll(async () => (await saved(page)).length).toBe(1);
  await set(page, { offline: true });
  await page.reload();
  await expect(shown(page)).toContainText('Write the payout report');
  await expect(page.getByRole('button', { name: /Start \d/ })).toHaveCount(0);
  await expect(shown(page).getByRole('checkbox')).toHaveCount(0);
  await set(page, { offline: false });
  await shown(page).getByRole('button', { name: /Try again|Reconnect/ }).click();
  await live(page);
  await expect(page.getByLabel(/^Select .*TASK-007$/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'You are offline' })).toHaveCount(0);
});
