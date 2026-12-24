import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FAST, live, row, signedIn } from './helpers.ts';

/** What section 6 of the REST contract asks of the app, on top of what the mockup did. */
const starts = (page: Page) => page.evaluate(() => [...window.mock.controls.starts]);
const newest = (page: Page) => page.evaluate(() => window.mock.store.project('billing').events.at(-1)?.event_id);
const file = (page: Page) => page.locator('main > div:not([inert]) .file');
const review = (page: Page) => page.locator('.ticket footer button.primary').first().click();
const dialog = (page: Page) => page.getByRole('dialog');

// ---- the start and the position of the stream (§6.4)

test('the first start asks for now; a reconnect names the last event', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  expect(await starts(page)).toEqual([null]);
  await page.evaluate(() => { window.mock.store.decideElsewhere('billing', 'ATN-004'); });
  const last = await newest(page);
  await page.evaluate(() => window.mock.controls.drop());
  await expect.poll(() => starts(page)).toEqual([null, last]);
  await live(page);
});
test('lost before the start frame: the position comes from the history, never from now again', async ({ page }) => {
  await signedIn(page, 'billing/attention', `${FAST}&start=60000`);
  await expect.poll(() => starts(page)).toEqual([null]);
  await page.evaluate(() => { window.mock.controls.startDelay = 0; window.mock.controls.drop(); window.mock.store.decideElsewhere('billing', 'ATN-004'); });
  const last = await newest(page);
  await live(page);
  expect(await starts(page)).toEqual([null, last]);
  // What happened in between is not missing.
  await expect(row(page, 'ATN-004')).toHaveCount(0);
});
test('a position that the server does not know is forgotten at once', async ({ page }) => {
  await signedIn(page, 'billing/attention');
  await live(page);
  await page.evaluate(() => { window.mock.controls.forgetPosition = true; window.mock.controls.drop(); });
  const last = await newest(page);
  // From now, then the position it had, which is refused, then the one that the history has.
  await expect.poll(() => starts(page)).toEqual([null, last, last]);
  await live(page);
});
test('a list that was read before the stream started is read again after it', async ({ page }) => {
  await signedIn(page, 'billing/attention', `${FAST}&start=3000`);
  await expect.poll(() => starts(page)).toEqual([null]);
  // Reads are answered first, then something happens that no event will tell, then the stream starts.
  await page.evaluate(() => { window.mock.store.project('billing').tasks[1]!.title = 'Renamed before the start'; });
  await live(page);
  await page.getByRole('link', { name: /^Tasks/ }).click();
  await expect(row(page, 'TASK-002')).toContainText('Renamed before the start');
});

// ---- the submitted file (§6.3)

test('a file that keeps changing: the decision closes, the note stays, and one button loads it again', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await review(page);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await dialog(page).getByRole('textbox').fill('My note');
  await page.evaluate(() => {
    window.mock.controls.movingFile = true;
    window.mock.store.emit(window.mock.store.project('billing'), 'task.artifact_changed', 'TASK-003', {});
  });
  await expect(dialog(page)).toHaveCount(0);
  const task = await page.evaluate(() => window.mock.store.project('billing').attention.find((a) => a.attention_key === 'ATN-003')?.task_key);
  expect(task).toBe('TASK-003');
  await expect(page.getByText('The file changed while it was loading.').first()).toBeVisible();
  await expect(file(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Make a decision' })).toBeDisabled();
  await page.evaluate(() => { window.mock.controls.movingFile = false; });
  await page.getByRole('button', { name: 'Load it again' }).click();
  await expect(file(page)).toBeVisible();
  await review(page);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await expect(dialog(page).getByRole('textbox')).toHaveValue('My note');
});
test('the stored copy broke after it was shown: approving is refused with the reason and the way out', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await review(page);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await page.evaluate(() => window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999'));
  await dialog(page).getByRole('button', { name: 'Approve and finish' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Somebody or something changed the stored copy. Do not approve it.');
  await expect(dialog(page).getByRole('button', { name: 'Approve and finish' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Ask for changes' }).click();
  await expect(dialog(page).getByRole('heading', { level: 2 })).toHaveText('Ask for changes?');
  await dialog(page).getByRole('button', { name: 'Ask for changes' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, 'ATN-003')).toHaveCount(0);
});
test('no copy: the size is left out, and the words do not claim a reason', async ({ page }) => {
  await signedIn(page, 'billing/tasks/TASK-003');
  await live(page);
  await page.evaluate(() => {
    const kept = window.mock.store.project('billing').files['TASK-003'];
    if (kept) Object.assign(kept, { text: null, size_bytes: null });
    window.mock.store.emit(window.mock.store.project('billing'), 'task.artifact_changed', 'TASK-003', {});
  });
  await page.getByText('The submitted file', { exact: true }).click();
  await expect(file(page)).toContainText('No copy of this file was handed in');
  await expect(file(page)).not.toContainText('too large');
  await expect(file(page).getByText('Size', { exact: true })).toHaveCount(0);
});
test('the name of a file never shows a secret of its address', async ({ page }) => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await page.evaluate(() => {
    const p = window.mock.store.project('billing');
    const t = p.tasks.find((x) => x.task_key === 'TASK-003');
    if (t) t.artifact_uri = 'https://files.example.org/out/large%20refunds.csv?key=hidden#top';
    window.mock.store.emit(p, 'task.artifact_changed', 'TASK-003', {});
  });
  await expect(file(page).locator('dl > div').filter({ hasText: 'File name' })).toHaveText(/large refunds\.csv\s*$/);
});

// ---- history, messages, approval and receipts (§6.4 to §6.6, §6.8, §6.10)

test('the history is asked for page by page, newest first, and the server searches', async ({ page }) => {
  await signedIn(page, 'billing/ledger/events');
  await live(page);
  const entries = page.locator('.audit details:has(.event)');
  await expect(entries).toHaveCount(50);
  await page.getByRole('button', { name: 'Show 50 more' }).click();
  await expect(entries).toHaveCount(100);
  await page.getByLabel('Search the history').fill('GRT-001 midnight');
  await expect(page.getByText('Nothing matches your search.')).toBeVisible();
  await page.getByLabel('Search the history').fill('grt-001');
  await expect(entries.first()).toBeVisible();
  for (const text of await entries.allInnerTexts()) expect(text).toMatch(/^(Receipt issued|Task completed)/);
  await page.getByLabel('Search the history').fill('');
  await page.getByLabel('What happened').selectOption({ label: 'Spec approved' });
  await expect(entries.first()).toContainText('Spec approved');
  for (const text of await entries.allInnerTexts()) expect(text).toMatch(/^Spec approved/);
});
const openMessages = async (page: Page, change: () => void): Promise<void> => {
  await signedIn(page, 'billing/ledger/webhooks');
  await live(page);
  await page.evaluate(change);
  await page.locator('summary', { hasText: 'Message list' }).click();
  await page.locator('.message', { hasText: 'Receipt issued' }).first().getByText('Show exact message').click();
};
test('the exact message of a receipt has the receipt in it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openMessages(page, () => {});
  await page.locator('figure').getByRole('button', { name: 'Copy the exact message' }).click();
  const sent = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as { type: string; payload: { grant_key: string }; grant: { grant_key: string; grant_hash: string } };
  expect(sent.type).toBe('grant.issued');
  expect(sent.grant.grant_key).toBe(sent.payload.grant_key);
  expect(sent.grant.grant_hash).toMatch(/^[0-9a-f]{64}$/);
});
test('an entry or a receipt that is missing: no message is shown instead of half a one', async ({ page }) => {
  await openMessages(page, () => { window.mock.store.project('billing').events.length = 0; });
  await expect(page.getByText('This entry cannot be found in the history')).toBeVisible();
  await expect(page.locator('figure')).toHaveCount(0);
  await page.goto('about:blank');
  await openMessages(page, () => { window.mock.store.project('billing').grants.length = 0; });
  await expect(page.getByText('The receipt of this message cannot be found')).toBeVisible();
  await expect(page.locator('figure')).toHaveCount(0);
});
test('a message that cannot be loaded can be tried again', async ({ page }) => {
  await openMessages(page, () => { window.mock.controls.failNext = true; });
  await expect(page.getByText('Could not load the message')).toBeVisible();
  await page.locator('.message').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('figure')).toBeVisible();
});
test('before a version is approved, exactly the tasks that will pause are named', async ({ page }) => {
  await signedIn(page, 'billing/specs');
  await live(page);
  await page.getByRole('button', { name: 'Approve this version' }).click();
  const named = await dialog(page).locator('ul.well li').allInnerTexts();
  expect(named.length).toBeGreaterThan(0);
  expect(named).toEqual(await page.evaluate(() => {
    const s = window.mock.store;
    const draft = s.project('billing').specs.flatMap((x) => x.revisions.filter((r) => r.status === 'DRAFT').map((r) => ({ key: x.spec_key, rev: r.rev })))[0]!;
    return s.impact('billing', draft.key, draft.rev).affected_tasks.map((t) => t.title);
  }));
});
test('a receipt names its check results, whatever their ids are', async ({ page }) => {
  await signedIn(page, 'billing/ledger?task=TASK-010', FAST);
  await live(page);
  const keys = await page.evaluate(() => {
    const p = window.mock.store.project('billing');
    const g = p.grants.find((x) => x.task_key === 'TASK-010')!;
    const numbers = [...g.attestation_ids];
    p.attestations.forEach((a) => { a.id = `ID ${a.att_key}`; });
    g.attestation_ids = numbers.map((k) => `ID ${k}`);
    window.mock.store.emit(p, 'grant.issued', g.grant_key, { task_key: 'TASK-010' });
    return numbers;
  });
  expect(keys.length).toBeGreaterThan(0);
  await page.locator('summary', { hasText: 'Receipt details' }).click();
  const list = page.locator('.receipt ul').first();
  await expect(list.locator('li')).toHaveCount(keys.length);
  for (const key of keys) await expect(list).toContainText(key);
  await expect(list).not.toContainText('ID');
});
test('a server that does not send the checks of a row: the row has no strip', async ({ page }) => {
  await signedIn(page, 'billing/tasks');
  await live(page);
  await page.evaluate(() => {
    const view = window.mock.store.viewTask.bind(window.mock.store);
    window.mock.store.viewTask = (p, t) => ({ ...view(p, t), gates: null });
    window.mock.store.emit(window.mock.store.project('billing'), 'task.ready', 'TASK-002', {});
  });
  await expect(row(page, 'TASK-002').locator('.micro')).toHaveCount(0);
  await expect(row(page, 'TASK-002')).toBeVisible();
});

// ---- exact text is never an old one (§6.8)

const LOST = 'Could not load';
const failRefresh = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.mock.controls.setScenario('failing');
    // The connection comes back and everything is read again, but the server cannot answer.
    window.mock.controls.drop();
  });
};
test('an exact message that was shown is hidden when it cannot be read again', async ({ page }) => {
  await openMessages(page, () => {});
  await expect(page.locator('figure')).toBeVisible();
  await failRefresh(page);
  await expect(page.locator('.message').getByText(`${LOST} the message`)).toBeVisible();
  await expect(page.locator('figure')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy the exact message' })).toHaveCount(0);
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await page.locator('.message').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('figure')).toBeVisible();
});
test('an exact message is hidden as soon as the connection is gone, and comes back with it', async ({ page }) => {
  await openMessages(page, () => {});
  await expect(page.locator('figure')).toBeVisible();
  await page.evaluate(() => { window.mock.controls.offline = true; });
  await expect(page.locator('figure')).toHaveCount(0);
  await expect(page.locator('.message').getByRole('alert')).toContainText(`${LOST} the message`);
  await page.evaluate(() => { window.mock.controls.offline = false; });
  await page.locator('.message').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('figure')).toBeVisible();
});
test('an exact message is hidden without a connection, also when the clock of the computer stands still', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00Z'));
  await openMessages(page, () => {});
  await expect(page.locator('figure')).toBeVisible();
  await page.evaluate(() => { window.mock.controls.offline = true; });
  await expect(page.locator('figure')).toHaveCount(0);
  await expect(page.locator('.message').getByRole('alert')).toContainText(`${LOST} the message`);
});
test('an exact message without a connection from the start: the line with Try again, not the offline page', async ({ page }) => {
  await signedIn(page, 'billing/ledger/webhooks');
  await live(page);
  await page.locator('summary', { hasText: 'Message list' }).click();
  await page.evaluate(() => { window.mock.controls.offline = true; });
  const message = page.locator('.message').first();
  await message.getByText('Show exact message').click();
  await expect(message.getByRole('alert')).toContainText(`${LOST} the message`);
  await expect(message.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(message).not.toContainText('saved on this device');
});
for (const [what, hash, open] of [
  ['record of a receipt', 'billing/ledger?task=TASK-010', 'Receipt details'],
  ['record of the history', 'billing/ledger/events', ''],
] as const) test(`the exact ${what} is hidden when it cannot be read again`, async ({ page }) => {
  await signedIn(page, hash);
  await live(page);
  if (open) await page.locator('summary', { hasText: open }).click();
  else await page.locator('.audit details:has(.event) > summary').first().click();
  await page.getByText('Show exact record').filter({ visible: true }).first().click();
  await expect(page.locator('figure').filter({ hasText: 'exactly as Deliver stored it' })).toBeVisible();
  await failRefresh(page);
  await expect(page.locator('figure').filter({ hasText: 'exactly as Deliver stored it' })).toHaveCount(0);
  await expect(page.getByText(`${LOST} the record`)).toBeVisible();
});
test('the exact text of the report is hidden without a connection', async ({ page }) => {
  await signedIn(page, 'billing/pulse');
  await live(page);
  await page.getByRole('button', { name: 'Export report' }).click();
  await dialog(page).getByText('Show exact text').click();
  await expect(dialog(page).locator('figure')).toBeVisible();
  await page.evaluate(() => { window.mock.controls.offline = true; });
  await expect(dialog(page).locator('figure')).toHaveCount(0);
  await expect(dialog(page).getByText(`${LOST} the text`)).toBeVisible();
});
for (const [what, breakIt, says] of [
  ['the report cannot be read again', () => {
    window.mock.controls.setScenario('failing');
    window.mock.store.emit(window.mock.store.project('billing'), 'task.artifact_changed', 'TASK-003', {});
  }, 'Could not refresh the report.'],
  ['the connection drops', () => { window.mock.controls.offline = true; }, 'This works'],
] as const) test(`the report cannot be downloaded from memory when ${what}`, async ({ page }) => {
  await signedIn(page, 'billing/pulse');
  await live(page);
  await page.getByRole('button', { name: 'Export report' }).click();
  const download = dialog(page).getByRole('link', { name: 'Download the report' });
  await expect(download).toBeVisible();
  await page.evaluate(breakIt);
  await expect(download).toHaveCount(0);
  await expect(dialog(page)).toContainText(says);
  if (what === 'the connection drops') {
    // The page tries again by itself.
    await page.evaluate(() => { window.mock.controls.offline = false; });
  } else {
    await expect(dialog(page).locator('footer')).toHaveCount(0);
    await page.evaluate(() => window.mock.controls.setScenario('normal'));
    await dialog(page).getByRole('button', { name: 'Try again' }).click();
  }
  await expect(download).toBeVisible({ timeout: 10_000 });
});

// ---- a decision without an answer (§6.3)

const banner = (page: Page) => page.locator('main > div:not([inert])').getByRole('region', { name: 'Pending decision' }).first();
/** Decides about ATN-003 with a note, and the request gets lost. */
const loseDecision = async (page: Page, choice = 'Approve and finish'): Promise<void> => {
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await review(page);
  if (choice !== 'Approve and finish') await dialog(page).getByRole('radio', { name: choice }).check();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await dialog(page).getByRole('textbox').fill('My note');
  await page.evaluate(() => { window.mock.controls.writeFault = 'lost-request'; });
  await dialog(page).getByRole('button', { name: choice, exact: true }).click();
  await expect(banner(page)).toBeVisible();
  // The review is read again a moment after the request got lost. The tests start after that.
  await page.waitForTimeout(200);
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toBeEnabled();
};
/** What the server holds: nobody has approved it. */
const notApproved = async (page: Page): Promise<void> =>
  expect(await page.evaluate(() => window.mock.store.project('billing').attention.find((a) => a.attention_key === 'ATN-003')?.status)).toBe('OPEN');
const backToReview = async (page: Page): Promise<void> => {
  await banner(page).getByRole('button', { name: 'Review it again' }).click();
  await expect(page.getByRole('region', { name: 'Pending decision' })).toHaveCount(0);
  await expect(page.locator('main > div:not([inert]) .ticket h2')).toHaveText('Pay out large refunds');
  await review(page);
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await expect(dialog(page).getByRole('textbox')).toHaveValue('My note');
};
test('no answer, then the file changes: the decision cannot be sent again, and the note goes back to the review', async ({ page }) => {
  await loseDecision(page);
  await page.evaluate(() => {
    const p = window.mock.store.project('billing');
    const t = p.tasks.find((x) => x.task_key === 'TASK-003')!;
    t.artifact_hash = 'f'.repeat(64);
    p.files['TASK-003']!.text = null;
    window.mock.store.emit(p, 'task.artifact_changed', 'TASK-003', {});
  });
  await expect(banner(page)).toContainText('The file changed after you decided');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toHaveCount(0);
  await notApproved(page);
  await backToReview(page);
});
test('no answer, then the file keeps changing: the decision cannot be sent again', async ({ page }) => {
  await loseDecision(page, 'Ask for changes');
  await page.evaluate(() => {
    window.mock.controls.movingFile = true;
    window.mock.store.emit(window.mock.store.project('billing'), 'task.artifact_changed', 'TASK-003', {});
  });
  await expect(banner(page)).toContainText('The file changed after you decided');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toHaveCount(0);
});
test('no answer, then the copy breaks unnoticed: sending again reads it first, and says what to do', async ({ page }) => {
  await loseDecision(page);
  // No event tells about it.
  await page.evaluate(() => window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999'));
  await banner(page).getByRole('button', { name: 'Send again' }).click();
  await expect(banner(page)).toContainText('Somebody or something changed the stored copy. Do not approve it.');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toHaveCount(0);
  await notApproved(page);
  await banner(page).getByRole('button', { name: 'Review it again' }).click();
  await expect(page.getByText('You cannot approve this.')).toBeVisible();
  await review(page);
  await dialog(page).getByRole('radio', { name: 'Ask for changes' }).check();
  await dialog(page).getByRole('button', { name: 'Continue' }).click();
  await expect(dialog(page).getByRole('textbox')).toHaveValue('My note');
});
for (const [field, words] of [['stored_copy', 'Somebody or something changed the stored copy. Do not approve it.'], [null, 'The file changed after you decided']] as const)
  test(`no answer, then the server refuses because of the file (${field ?? 'another file'}): plain words and the way back`, async ({ page }) => {
    await loseDecision(page);
    // It breaks after the last look at it, so only the server knows.
    await page.evaluate((name) => {
      const make = window.mock.store.resolve.bind(window.mock.store);
      window.mock.store.resolve = () => {
        window.mock.store.resolve = make;
        throw Object.assign(window.mock.refusal('ARTIFACT_HASH_MISMATCH', 409), { details: name ? { field: name } : {} });
      };
    }, field);
    await banner(page).getByRole('button', { name: 'Send again' }).click();
    await expect(banner(page)).toContainText(words);
    await expect(banner(page).getByRole('button', { name: 'Send again' })).toHaveCount(0);
    await backToReview(page);
  });
test('no answer, and the review cannot be read again: nothing can be sent until it can', async ({ page }) => {
  await loseDecision(page);
  await page.evaluate(() => {
    window.mock.controls.setScenario('failing');
    window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' });
  });
  await expect(banner(page)).toContainText('The review could not be read again');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toBeDisabled();
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await banner(page).getByRole('button', { name: 'Check again' }).click();
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toBeEnabled();
});
test('no answer, and somebody else decided something different: it is not called confirmed', async ({ page }) => {
  await loseDecision(page);
  await page.evaluate(() => window.mock.store.decideElsewhere('billing', 'ATN-003'));
  await expect(banner(page)).toContainText('Somebody decided this before you.');
  await expect(banner(page)).toContainText('“Stopped” is saved for “Pay out large refunds”. Your decision “Approve and finish” was not used.');
  await expect(banner(page)).toContainText('My note');
  await expect(banner(page)).not.toContainText('Decision confirmed');
  await expect(banner(page).getByRole('button', { name: 'Send again' })).toHaveCount(0);
  await banner(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('region', { name: 'Pending decision' })).toHaveCount(0);
});
test('no answer to "Ask for changes" about a broken copy: that can still be sent again', async ({ page }) => {
  await loseDecision(page, 'Ask for changes');
  await page.evaluate(() => {
    window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999');
    window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' });
  });
  await expect(page.getByText('You cannot approve this.')).toBeVisible();
  await banner(page).getByRole('button', { name: 'Send again' }).click();
  await expect(row(page, 'ATN-003')).toHaveCount(0);
});
