import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, drift, heading, live, main, menu, signedIn } from './helpers.ts';

/** What each page shows, on simulated data. */
const open = async (page: Page, hash: string): Promise<void> => {
  await signedIn(page, `expenses/${hash}`);
  await live(page);
};
const section = (page: Page, name: string | RegExp) => page.locator('main section').filter({ has: page.getByRole('heading', { name }) });

test('the sky: what needs you, then what is on its way and why it is not done, then what is proven', async ({ page }) => {
  await open(page, 'now');
  await expect(heading(page)).toHaveText('4 of 10 planets are lit');
  await expect(main(page)).toContainText('2 things need you.');
  await expect(page).toHaveTitle('(2) Sky, Deliver');
  await expect(menu(page, 'Sky 2 need your eyes')).toBeVisible();
  const needs = page.getByRole('list', { name: 'What needs you' }).getByRole('listitem');
  await expect(needs).toHaveText([/Show totals while they load.*Only your yes is missing.*you like it/, /Take your expenses with you.*A plan to read.*Revision 2/]);
  const way = section(page, /^On their way/);
  // What failed stands first. Each check has its word and its reason.
  await expect(way.getByRole('listitem').first()).toContainText(/Make it fast on an old phone.*1 of 2 checks failed.*Opens in 0\.9 seconds.*test script.*Eclipsed.*No proof for this launch yet.*Dark/s);
  await expect(way).toContainText('Not launched yet, so there is nothing to look at');
  await expect(section(page, 'What is proven')).toContainText(/Monthly totals in a blink.*1 of 5 lit.*The page is fast.*Eclipsed.*The numbers stay right.*Lit.*Split a bill with a friend.*0 of 2 lit.*1 bright star/s);
  await needs.first().getByRole('link').click();
  await expect(heading(page)).toHaveText('Show totals while they load');
  await expect(heading(page)).toBeFocused();
});
test('a request for a new version, and a plan that changed, say so in the sky', async ({ page }) => {
  await open(page, 'now');
  await page.evaluate(() => { window.mock.store.decide('expenses', 'ATN-001', { decision: 'REQUEST_REVISION', comment: 'Calmer.', confirm: true }); });
  await expect(section(page, /^On their way/)).toContainText('You asked for a new version. It has not come in yet');
  await drift(page);
  await expect(page.getByRole('list', { name: 'What needs you' })).toContainText(/Show totals while they load.*The plan changed\./s);
});

test('the stars: each plan with its light in words', async ({ page }) => {
  await open(page, 'plans');
  for (const [kind, text] of [['Nebulas', /Take your expenses with you.*Read it, 3 planets/s], ['Dim stars', /Monthly totals in a blink.*1 of 5 planets lit, 1 eclipsed/s], ['Dead stars', /Split a bill.*0 of 2 planets lit/s], ['Bright stars', /Bring in your bank file.*3 of 3 planets lit/s]] as const) {
    await expect(section(page, new RegExp(kind))).toContainText(text);
  }
});
test('a new draft does not take the light of the approved plan away', async ({ page }) => {
  await open(page, 'plans');
  await page.evaluate(() => { window.mock.store.draft('expenses', { title: 'Bring in your bank file', by: 'worker-a', content: 'More', reqs: [{ name: 'x', title: 'More', checks: [{ name: 'y', text: 'It is there.' }] }] }, 'SPEC-001'); });
  await expect(section(page, /Bright stars/)).toContainText('3 of 3 planets lit. Revision 2 waits to be read');
  await section(page, /Bright stars/).getByRole('link').click();
  await expect(main(page)).toContainText('Revision 1 counts until you approve this one: 3 of 3 lit.');
});

test('one plan: its planets with their checks, who sent each result, its missions and its text', async ({ page }) => {
  await open(page, 'plan/SPEC-002');
  await expect(main(page)).toContainText('A dim star, 1 of 5 planets lit.');
  const planets = section(page, /^Planets/);
  await expect(planets).toContainText(/The numbers stay right.*Lit.*Proof.*Same numbers.*Shown by worker-b, the same name did the work, launch .*Count each month once/s);
  await expect(planets).toContainText(/Loading feels calm.*Dark.*Your eyes.*Only your yes is missing: Show totals while they load/s);
  // One check that several tasks have.
  await planets.getByText('1 of 3 missions have it.').click();
  await expect(planets).toContainText(/No number changed\. Shown by reader-d, launch \w+, for Show totals while they load, still on its way/);
  await expect(section(page, /^Missions/)).toContainText(/1 of 4 landed.*Make it fast on an old phone/s);
  await expect(section(page, 'What stays the same')).toContainText('Every number stays the same as today.');
});
test('what changed since the revision before is marked, and heard, and can be turned off', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await expect(main(page).locator('ins')).toContainText([/the amount/, /currency/, '20,000', 'An expense in another currency shows that currency.']);
  await expect(main(page).locator('del')).toContainText([/amount/, '50,000']);
  await expect(main(page).locator('ins').first()).toContainText('new: ');
  await page.getByRole('checkbox', { name: 'Mark what changed since revision 1' }).press('Space');
  await expect(main(page).locator('ins, del')).toHaveCount(0);
  await expect(main(page)).toContainText('It stops at 20,000 rows');
  // The revision before has its own page.
  await page.getByText('All revisions and who approved').click();
  await page.getByRole('link', { name: 'Revision 1' }).click();
  await expect(main(page)).toContainText('It stops at 50,000 rows');
  await expect(heading(page)).toBeFocused();
  await expect(button(page, /approve/i)).toHaveCount(0);
  await page.getByRole('link', { name: 'Go to revision 2' }).click();
  await expect(main(page)).toContainText('20,000');
});
test('in a long plan the planets that did not change stand apart', async ({ page }) => {
  await signedIn(page, 'shop/plan/SPEC-200');
  await expect(section(page, /^Planets/)).toContainText('59 planets did not change');
  await expect(section(page, /^Planets/).locator('h3 ins')).toHaveText([/^new:\s*, slowly$/]);
});
test('an address with a requirement goes to it', async ({ page }) => {
  await signedIn(page, 'shop/plan/SPEC-200/REQ-900');
  await page.evaluate(() => { const r = window.mock.store.spec('shop', 'SPEC-150').reqs[2]!.req_key; location.hash = `#/shop/plan/SPEC-150/${r}`; });
  await expect(page.locator('.req').nth(2)).toBeInViewport();
});

test('one task: checks, the work, launches, and what the owner wrote', async ({ page }) => {
  await open(page, 'task/TASK-005');
  await expect(main(page)).toContainText('1 of 2 checks failed.');
  await expect(section(page, 'Launches').locator('li')).toHaveText([/Launched by worker-c\. Eclipsed: Opens in 0\.9 seconds/, /Eclipsed: Opens in 1\.6 seconds/]);
  await expect(section(page, 'The work')).toContainText(/Smaller pictures at the start\..*work\.md.*The copy below has exactly this fingerprint/s);
  await page.evaluate(() => { location.hash = '#/expenses/task/TASK-003'; });
  await expect(section(page, 'Beyond the horizon')).toContainText('Landed with proof');
  await expect(main(page)).toContainText('the same name did the work');
});
test('the work is read in parts, and what looks different is marked', async ({ page }) => {
  await open(page, 'task/TASK-004');
  const work = section(page, 'The work');
  await expect(work.locator('.line')).toHaveCount(12);
  await expect(page.locator('aside')).toContainText('Only the first 12 of 42 lines are shown.');
  await button(page, 'Show all 42 lines').click();
  await expect(work.locator('.line')).toHaveCount(42);
  await expect(page.locator('aside')).not.toContainText('are shown');
  await page.evaluate(() => {
    const { store } = window.mock;
    store.launch('expenses', 'TASK-005', 'worker-c', Array.from({ length: 1300 }, (_, i) => (i === 700 ? 'pay the p\u0430yee' : `line ${i + 1}`)).join('\n'));
    location.hash = '#/expenses/task/TASK-005';
  });
  await expect(work).toContainText('Show all 1,300 lines');
  await button(page, 'Show all 1,300 lines').click();
  await expect(work).toContainText('1 letter from another alphabet, in line 701');
  await expect(work.getByRole('status')).toHaveText('Lines 1 to 500 of 1,300');
  await work.getByLabel('Line').fill('701');
  await work.getByLabel('Line').press('Enter');
  await expect(work.locator('.at')).toContainText('pay the p\u0430yee');
  await expect(work.locator('.at')).toBeInViewport();
  await expect(work.getByRole('status')).toContainText('You are at line 701');
  await button(page, 'Next part').click();
  await expect(work.getByRole('status')).toHaveText('Lines 1,001 to 1,300 of 1,300');
  await expect(button(page, 'Next part')).toBeDisabled();
});
test('words from an agent are never code, and hidden characters are seen', async ({ page }) => {
  await open(page, 'now');
  await page.evaluate(() => {
    const { store } = window.mock;
    const task = store.plan('expenses', 'SPEC-003', '<img src=x onerror=alert(1)> to the p\u0430yee', '<b>bold</b>', ['half']);
    store.launch('expenses', task, '<i>me</i>', '<script>alert(1)</script>', '<u>done</u>', 'javascript:alert(1)');
    store.show('expenses', task, 0, false, '<i>me</i>', '<s>no</s>', 'javascript:alert(2)');
    location.hash = `#/expenses/task/${task}`;
  });
  await expect(heading(page)).toContainText('<img src=x');
  await expect(heading(page).getByRole('img')).toHaveAccessibleName(/another alphabet/);
  await expect(main(page)).toContainText(/<s>no<\/s>.*<u>done<\/u>.*<script>.*<b>bold<\/b>/s);
  await expect(main(page).locator('img, script, u, s, [href^=javascript]')).toHaveCount(0);
});

test('the horizon: newest first, one record in full, and the export', async ({ page }) => {
  await open(page, 'records');
  await expect(main(page).locator('summary')).toContainText(['Count each month once', 'Skip what is already there', 'Read the bank file']);
  await main(page).locator('summary').last().press('Enter');
  await expect(main(page).locator('details[open]')).toContainText(/GRT-001.*TASK-001.*SPEC-001, revision 1.*Results that count.*This is the first one/s);
  const saved = page.waitForEvent('download');
  await button(page, 'Save as a file').click();
  expect((await saved).suggestedFilename()).toBe('deliver-expenses.md');
  await page.evaluate(() => { location.hash = '#/expenses/records/GRT-002'; });
  await expect(main(page).locator('details')).toHaveCount(1);
  await expect(main(page).locator('details[open]')).toContainText('Skip what is already there');
  await page.getByRole('link', { name: 'Show all records' }).click();
  await expect(main(page).locator('details')).toHaveCount(3);
});

test('the beacons: address, events, and what waits, died or arrived', async ({ page }) => {
  await open(page, 'beacons');
  const chat = page.locator('.beacons > li').filter({ hasText: 'chat.example' });
  await expect(chat).toContainText(/2 pulses lost.*A mission landed, or something needs your eyes.*https:\/\/chat\.example\/hooks\/me.*CHAT_SECRET.*Lost after 6 tries\. No answer from chat\.example/s);
  await expect(main(page)).not.toContainText('Arrived');
  await button(page, 'Show what arrived too').click();
  await expect(page.locator('.beacons > li').filter({ hasText: 'tools.example' })).toContainText(/Pulses 3.*Landed: Count each month once.*Arrived/s);
  // A pulse that is on its way is looked at again, because nothing tells the page that it arrived.
  await page.evaluate(() => { window.mock.store.happen('expenses', 'attention.opened', 'ATN-009', { task_key: 'TASK-004' }); });
  await expect(chat).toContainText('On its way');
  await page.evaluate(() => { for (const m of window.mock.store.project('expenses').outbox) if (m.status === 'PENDING') Object.assign(m, { status: 'SENT', sent_at: new Date().toISOString() }); });
  await expect(chat).not.toContainText('On its way', { timeout: 8000 });
});

test('a page whose data does not load says so, and Try again works', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  await page.evaluate(() => { window.mock.controls.failNext = true; location.hash = '#/expenses/task/TASK-005'; });
  await expect(main(page).getByRole('alert').first()).toContainText('This did not load.');
  await expect(heading(page)).toBeFocused();
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(heading(page)).toHaveText('Make it fast on an old phone');
});
test('a plan or a task that is not there says so', async ({ page }) => {
  for (const [hash, text] of [['plan/SPEC-999', 'Spec number SPEC-999 was not found.'], ['task/TASK-999', 'Task number TASK-999 was not found.']] as const) {
    await signedIn(page, `expenses/${hash}`);
    await expect(main(page).getByRole('alert')).toContainText(text);
  }
});
