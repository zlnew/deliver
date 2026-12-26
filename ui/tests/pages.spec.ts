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
  await expect(heading(page)).toHaveText('5 of 12 planets are lit');
  await expect(main(page)).toContainText('3 things wait for your eyes.');
  await expect(page).toHaveTitle('(3) Sky, NovaLit');
  await expect(menu(page, 'Sky 3 need your eyes')).toBeVisible();
  const needs = section(page, /^Waits for your eyes/).getByRole('listitem');
  await expect(needs).toHaveText([/Show totals while they load.*you like it.*Look/s, /Take your expenses with you.*A nebula that wants to be a star\. You decide\..*Read/s, /Search as you type.*it was just there.*Look/s]);
  const way = section(page, /^Out in the dark/);
  // What failed stands first, with the check that failed.
  await expect(way.getByRole('listitem').first()).toContainText(/Make it fast on an old phone.*Eclipsed: The page opens in 0\.5 seconds/s);
  await expect(way).toContainText('Still on the ground');
  await expect(section(page, /^How far the light has come/)).toContainText(/Monthly totals in a blink.*1 of 5 planets lit, 1 eclipsed.*Split a bill with a friend.*0 of 2 planets lit.*bright star.*Every planet lit/s);
  await needs.first().getByRole('link').click();
  await expect(heading(page)).toHaveText('Show totals while they load');
  await expect(heading(page)).toBeFocused();
});
test('a request for a new launch, and a plan that changed, say so in the sky', async ({ page }) => {
  await open(page, 'now');
  await page.evaluate(() => { window.mock.store.decide('expenses', 'ATN-001', { decision: 'REQUEST_REVISION', comment: 'Calmer.', confirm: true }); });
  await expect(section(page, /^Out in the dark/)).toContainText('You asked for a new launch');
  await drift(page);
  await expect(section(page, /^Waits for your eyes/)).toContainText(/Show totals while they load.*Its star changed\./s);
});

test('the stars: each plan with its light in words', async ({ page }) => {
  await open(page, 'plans');
  for (const [kind, text] of [['Nebulas', /Take your expenses with you.*Waits for your eyes, 3 planets so far/s], ['Rising stars', /Monthly totals in a blink.*1 of 5 planets lit, 1 eclipsed/s], ['Dark stars', /Split a bill.*0 of 2 planets lit/s], ['Bright stars', /Bring in your bank file.*3 of 3 planets lit/s]] as const) {
    await expect(section(page, new RegExp(kind))).toContainText(text);
  }
});
test('a new draft does not take the light of the approved plan away', async ({ page }) => {
  await open(page, 'plans');
  await page.evaluate(() => { window.mock.store.draft('expenses', { title: 'Bring in your bank file', by: 'worker-a', content: 'More', reqs: [{ name: 'x', title: 'More', checks: [{ name: 'y', text: 'It is there.' }] }] }, 'SPEC-001'); });
  await expect(section(page, /Bright stars/)).toContainText('3 of 3 planets lit. Cycle 2 waits for your eyes');
  await section(page, /Bright stars/).getByRole('link').click();
  await expect(main(page)).toContainText('Cycle 1 shines until you say yes to this one: 3 of 3 lit.');
});

test('one plan: one line for each planet, a press shows its checks and who sent each result, then its probes and its text', async ({ page }) => {
  await open(page, 'plan/SPEC-002');
  await expect(main(page)).toContainText('A rising star, 1 of 5 planets lit.');
  const planets = section(page, /^Planets/);
  await expect(planets).toContainText(/The numbers stay right.*Lit: Same numbers.*Said by the same name that did the work\./s);
  const one = (name: string) => planets.locator('details.planet').filter({ hasText: name });
  await expect(one('Loading feels calm').locator('summary')).toHaveText(/Dark: it waits for your eyes/);
  await expect(one('The page is fast').locator('summary')).toHaveText(/Eclipsed: Opens in 0\.9 seconds/);
  await expect(planets.getByText('Signal from worker-b')).toBeHidden();
  await one('The numbers stay right').locator('summary').click();
  await expect(one('The numbers stay right')).toContainText(/The old and the new totals are equal.*Signal from worker-b, the same name that did the work, launch \w+, for Count each month once/s);
  await expect(planets.getByText('Signal from worker-b')).toBeVisible();
  // With the keyboard too.
  await one('Loading feels calm').locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(one('Loading feels calm')).toContainText(/Your eyes.*Only your eyes can light this: Show totals while they load/s);
  await expect(one('Loading feels calm').locator('.asks')).toBeVisible();
  // One check that several tasks have.
  await expect(one('Nothing else changes').locator('summary').first()).toHaveText(/Dark: 1 of 3 signals arrived/);
  await one('Nothing else changes').locator('summary').first().click();
  await planets.getByText('1 of 3 probes found it.').click();
  await expect(planets).toContainText(/No number changed\. Signal from reader-d, launch \w+, for Show totals while they load, still out there/);
  await expect(section(page, /^Probes/)).toContainText(/1 of 4 crossed the horizon.*Make it fast on an old phone/s);
  await expect(section(page, /^What stays the same/).last()).toContainText('Every number stays the same as today.');
});
test('what changed since the revision before is marked, and heard, and can be turned off', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await expect(main(page).locator('ins')).toContainText([/the amount/, /currency/, '20,000', 'An expense in another currency shows that currency.']);
  await expect(main(page).locator('del')).toContainText([/amount/, '50,000']);
  await expect(main(page).locator('ins').first()).toContainText('new: ');
  await page.getByRole('checkbox', { name: 'Show what moved since cycle 1' }).press('Space');
  await expect(main(page).locator('ins, del')).toHaveCount(0);
  await expect(main(page)).toContainText('It stops at 20,000 rows');
  // The revision before has its own page.
  await page.getByText('All cycles of this star').click();
  await page.getByRole('link', { name: 'Cycle 1' }).click();
  await expect(main(page)).toContainText('It stops at 50,000 rows');
  await expect(heading(page)).toBeFocused();
  await expect(button(page, /ignite/i)).toHaveCount(0);
  await page.getByRole('link', { name: 'Fly to cycle 2' }).click();
  await expect(main(page)).toContainText('20,000');
});
test('in a long plan the planets that did not change stand apart', async ({ page }) => {
  await signedIn(page, 'shop/plan/SPEC-200');
  await expect(section(page, /^Planets/)).toContainText('59 planets did not move');
  await expect(section(page, /^Planets/).locator('h3 ins')).toHaveText([/^new:\s*, slowly$/]);
});
test('an address with a requirement goes to it', async ({ page }) => {
  await signedIn(page, 'shop/plan/SPEC-200/REQ-900');
  await page.evaluate(() => { const r = window.mock.store.spec('shop', 'SPEC-150').reqs[2]!.req_key; location.hash = `#/shop/plan/SPEC-150/${r}`; });
  await expect(page.locator('details.planet').nth(2)).toBeInViewport();
  // It is open, and the others are not.
  await expect(page.locator('details.planet[open]')).toHaveCount(1);
  await expect(page.locator('details.planet').nth(2)).toHaveAttribute('open', '');
});

test('one task: checks, the work, launches, and what the owner wrote', async ({ page }) => {
  await open(page, 'task/TASK-005');
  await expect(main(page)).toContainText('1 of 2 lights eclipsed.');
  await expect(section(page, 'Launches').locator('li')).toHaveText([/Launched by worker-c\. Eclipsed: Opens in 0\.9 seconds/, /Eclipsed: Opens in 1\.6 seconds/]);
  await expect(section(page, 'What came back')).toContainText(/Smaller pictures at the start\..*work\.md.*What you see below has exactly this spectrum/s);
  await page.evaluate(() => { location.hash = '#/expenses/task/TASK-003'; });
  await expect(section(page, 'Past the horizon')).toContainText('Crossed with all its light');
  await expect(main(page)).toContainText('the same name that did the work');
});
test('the work is read in parts, and what looks different is marked', async ({ page }) => {
  await open(page, 'task/TASK-004');
  const work = section(page, 'What came back');
  await expect(work.locator('.line')).toHaveCount(12);
  await expect(page.locator('aside')).toContainText('Only the first 12 of 42 lines are shown.');
  await button(page, 'Look closer, all 42 lines').click();
  await expect(work.locator('.line')).toHaveCount(42);
  await expect(page.locator('aside')).not.toContainText('are shown');
  await page.evaluate(() => {
    const { store } = window.mock;
    store.launch('expenses', 'TASK-005', 'worker-c', Array.from({ length: 1300 }, (_, i) => (i === 700 ? 'pay the p\u0430yee' : `line ${i + 1}`)).join('\n'));
    location.hash = '#/expenses/task/TASK-005';
  });
  await expect(work).toContainText('Look closer, all 1,300 lines');
  await button(page, 'Look closer, all 1,300 lines').click();
  await expect(work).toContainText('1 letter from another alphabet, in line 701');
  await expect(work.getByRole('status')).toHaveText('Lines 1 to 500 of 1,300');
  await work.getByLabel('Line').fill('701');
  await work.getByLabel('Line').press('Enter');
  await expect(work.locator('.at')).toContainText('pay the p\u0430yee');
  await expect(work.locator('.at')).toBeInViewport();
  await expect(work.getByRole('status')).toContainText('You are at line 701');
  await button(page, 'Fly on').click();
  await expect(work.getByRole('status')).toHaveText('Lines 1,001 to 1,300 of 1,300');
  await expect(button(page, 'Fly on')).toBeDisabled();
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
  await expect(main(page).locator('summary')).toContainText(['Remember every word', 'Count each month once', 'Skip what is already there', 'Read the bank file']);
  await main(page).locator('summary').last().press('Enter');
  await expect(main(page).locator('details[open]')).toContainText(/GRT-001.*TASK-001.*SPEC-001, cycle 1.*The signals that count.*This is the first one/s);
  const saved = page.waitForEvent('download');
  await button(page, 'Take the past with you').click();
  expect((await saved).suggestedFilename()).toBe('novalit-expenses.md');
  await page.evaluate(() => { location.hash = '#/expenses/records/GRT-002'; });
  await expect(main(page).locator('details')).toHaveCount(1);
  await expect(main(page).locator('details[open]')).toContainText('Skip what is already there');
  await page.getByRole('link', { name: 'Look at all of them' }).click();
  await expect(main(page).locator('details')).toHaveCount(4);
});

test('the beacons: address, events, and what waits, died or arrived', async ({ page }) => {
  await open(page, 'beacons');
  const chat = page.locator('.beacons > li').filter({ hasText: 'chat.example' });
  await expect(chat).toContainText(/2 pulses lost.*Something crosses the horizon, or something waits for your eyes.*https:\/\/chat\.example\/hooks\/me.*CHAT_SECRET.*Lost after 6 tries\. No answer from chat\.example/s);
  await expect(main(page)).not.toContainText('Arrived');
  await button(page, 'Look at what arrived too').click();
  await expect(page.locator('.beacons > li').filter({ hasText: 'tools.example' })).toContainText(/Pulses 4.*Crossed the horizon: Count each month once.*Arrived/s);
  // A pulse that is on its way is looked at again, because nothing tells the page that it arrived.
  await page.evaluate(() => { window.mock.store.happen('expenses', 'attention.opened', 'ATN-009', { task_key: 'TASK-004' }); });
  await expect(chat).toContainText('On its way');
  await page.evaluate(() => { for (const m of window.mock.store.project('expenses').outbox) if (m.status === 'PENDING') Object.assign(m, { status: 'SENT', sent_at: new Date().toISOString() }); });
  await expect(chat).not.toContainText('On its way', { timeout: 8000 });
});

test('a page whose data does not load says so, and Look again works', async ({ page }) => {
  await signedIn(page, 'expenses/plans');
  await live(page);
  await page.evaluate(() => { window.mock.controls.setScenario('failing'); location.hash = '#/expenses/task/TASK-005'; });
  await expect(main(page).getByRole('alert').first()).toContainText('This light did not reach you.');
  await expect(heading(page)).toBeFocused();
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await main(page).getByRole('button', { name: 'Look again' }).click();
  await expect(heading(page)).toHaveText('Make it fast on an old phone');
});
test('a plan or a task that is not there says so', async ({ page }) => {
  for (const [hash, text] of [['plan/SPEC-999', 'Spec number SPEC-999 was not found.'], ['task/TASK-999', 'Task number TASK-999 was not found.']] as const) {
    await signedIn(page, `expenses/${hash}`);
    await expect(main(page).getByRole('alert')).toContainText(text);
  }
});
