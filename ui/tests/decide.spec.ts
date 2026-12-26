import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { FATE, button, choose, heading, live, main, says, set, signedIn } from './helpers.ts';

/** What the owner decides about a proposed star, answers to a probe, and sees of the beacons. */
const open = async (page: Page, hash: string, project = 'expenses'): Promise<void> => {
  await signedIn(page, `${project}/${hash}`);
  await live(page);
};
const dialog = (page: Page) => page.getByRole('dialog');
const aside = (page: Page) => page.locator('aside');
const proposal = (page: Page) => page.evaluate(() => window.mock.store.spec('expenses', 'SPEC-004').proposal);
const beacon = (page: Page, name: string) => page.locator('.beacons > li').filter({ has: page.getByRole('heading', { name }) });

for (const [way, state, field, said, after] of [
  ['Shape it again', 'CHANGES', 'Your words', 'It gathers again, around your words.', /It gathers again, around your words\..*What you said.*Only the newest month\./s],
  ['Let it fade', 'REJECTED', 'Why does it get no light?', 'It faded. Your words stay with it.', /It faded\. You gave it no light\..*What you said.*Only the newest month\..*Nothing waits for your eyes/s],
] as const) test(`${way}: with the keyboard, only with words, and the words stay`, async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await button(page, FATE).press('Enter');
  await button(page, new RegExp(`^${way}`)).press('Enter');
  const send = dialog(page).getByRole('button', { name: way, exact: true });
  await send.press('Enter');
  await expect(dialog(page).getByRole('alert')).toHaveText('Silence says nothing. Write a few words.');
  await expect(page.getByLabel(field)).toBeFocused();
  expect(await proposal(page)).toMatchObject({ state: 'PROPOSED' });
  await page.keyboard.type('Only the newest month.');
  await send.press('Enter');
  await expect(says(page)).toHaveText(said);
  expect(await proposal(page)).toMatchObject({ state, words: 'Only the newest month.' });
  await expect(dialog(page)).toHaveCount(0);
  await expect(heading(page)).toBeFocused();
  await expect(main(page)).toContainText(after);
  await expect(button(page, FATE)).toHaveCount(0);
});
test('from a window with words the way back leads to all choices, and the words are kept', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await choose(page);
  await button(page, /^Let it fade/).click();
  await dialog(page).getByRole('textbox').fill('Not now.');
  await button(page, 'Turn back').click();
  await expect(button(page, /ignite cycle 2/i)).toBeVisible();
  await button(page, /^Shape it again/).click();
  await expect(dialog(page).getByRole('textbox')).toHaveValue('Not now.');
});
test('a star that was written again a moment ago is not sent back unread', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await choose(page);
  await button(page, /^Shape it again/).click();
  await dialog(page).getByRole('textbox').fill('Shorter.');
  // Written and proposed again, before the page heard of it.
  await page.evaluate(() => { window.mock.store.project('expenses').specs[3]!.revs[1]!.content += '\n- And it costs money.'; });
  await dialog(page).getByRole('button', { name: 'Shape it again', exact: true }).click();
  await expect(aside(page)).toContainText('This star changed while you were reading.');
  expect(await proposal(page)).toMatchObject({ state: 'PROPOSED' });
});
test('an old cycle decides nothing, and the page says so', async ({ page }) => {
  await open(page, 'plan/SPEC-004/1');
  await expect(main(page)).toContainText('This is old light. There is a newer cycle.');
  await expect(button(page, FATE)).toHaveCount(0);
  // A newer one comes while somebody reads.
  await page.evaluate(() => { location.hash = '#/expenses/plan/SPEC-004/2'; });
  await choose(page);
  await page.evaluate(() => window.mock.store.draft('expenses', { title: 'Take your expenses with you', by: 'worker-b', content: 'Newer', reqs: [{ name: 'a', title: 'A', checks: [{ name: 'b', text: 'B' }] }] }, 'SPEC-004'));
  await expect(dialog(page).getByRole('alert')).toContainText('This star changed while you were writing.');
  await expect(button(page, /ignite cycle 2/i)).toBeDisabled();
  await expect(button(page, /^Shape it again/)).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(main(page)).toContainText('This is old light. There is a newer cycle.');
  await expect(button(page, FATE)).toHaveCount(0);
});
test('a draft that nobody proposed can only be ignited, and only when asked for', async ({ page }) => {
  await open(page, 'plan/SPEC-009');
  await expect(aside(page)).toContainText('It has not asked for your eyes yet, and it can still change.');
  await expect(button(page, FATE)).toHaveCount(0);
  await button(page, 'Decide now anyway').click();
  await choose(page);
  await expect(button(page, /ignite cycle 1/i)).toBeEnabled();
  // The server takes no other decision about it.
  await expect(button(page, /^(Shape it again|Let it fade)/)).toHaveCount(0);
});
test('faded stars stand apart, and are not in the sky', async ({ page }) => {
  await open(page, 'plans');
  await expect(page.locator('main section').filter({ has: page.getByRole('heading', { name: /^Faded/ }) })).toContainText(/Share your month with everybody.*My spending is nobody’s business/s);
  await page.evaluate(() => { location.hash = '#/expenses/now'; });
  await expect(main(page)).toContainText('Keep a photo of every receipt');
  await expect(main(page)).not.toContainText('Share your month');
});

test('a probe asks: the sky says so, and the answer opens it again', async ({ page }) => {
  await open(page, 'now');
  const asks = page.locator('main section.needs').getByRole('link', { name: /Mark an expense as shared/ });
  await expect(asks).toContainText('It asks: A friend owes 30');
  await asks.click();
  await expect(main(page)).toContainText('It asks you something.');
  // It can not land before the answer.
  await expect(button(page, 'Let it cross in the dark')).toHaveCount(0);
  await button(page, 'Answer it').press('Enter');
  await expect(aside(page).getByRole('alert')).toHaveText('Silence says nothing. Write a few words.');
  await expect(page.getByLabel('Your answer')).toBeFocused();
  await page.keyboard.type('They stay open.');
  await button(page, 'Answer it').press('Enter');
  await expect(says(page)).toHaveText('Your answer stays with the probe.');
  await expect(main(page)).toContainText(/What it asked you.*A friend owes 30.*worker-c.*They stay open\..*You/s);
  await expect(page.getByLabel('Your answer')).toHaveCount(0);
});
test('an answer never goes to another question', async ({ page }) => {
  await open(page, 'task/TASK-007');
  await page.getByLabel('Your answer').fill('They stay open.');
  // Somebody else answered, and it asked the next thing, before the page heard of it.
  await page.evaluate(() => { const q = window.mock.store.find('expenses', 'TASK-007').questions; q[0]!.answer = 'Gone.'; q[0]!.answered_at = new Date().toISOString(); q.push({ text: 'May I delete the old ones?', by: 'worker-c', at: new Date().toISOString(), answer: null, answered_at: null }); });
  await button(page, 'Answer it').click();
  await expect(aside(page).getByRole('alert').first()).toContainText('This probe changed while you were reading.');
  expect(await page.evaluate(() => window.mock.store.find('expenses', 'TASK-007').questions[1]!.answer)).toBeNull();
});
test('a probe that waits for two things stands in the sky once', async ({ page }) => {
  await open(page, 'now');
  const rows = page.locator('main section.needs').getByRole('link', { name: /Show totals while they load/ });
  await expect(rows).toHaveCount(1);
  await page.evaluate(() => window.mock.store.ask('expenses', 'TASK-004', 'worker-c', 'Which month first?'));
  await expect(rows).toContainText('It asks: Which month first?');
  await expect(rows).toHaveCount(1);
});

test('beacons: who listens, for what, what it heard, what waits and what was lost', async ({ page }) => {
  await open(page, 'beacons');
  await expect(page.locator('.beacons > li')).toHaveCount(3);
  await expect(beacon(page, 'phone')).toContainText(/Awake.*A nebula waits for your eyes, or a probe asks you something, or only your eyes are missing.*Waits for your eyes: Search as you type.*0 pulses.*Nothing waits/s);
  await expect(beacon(page, 'phone').getByRole('button')).toHaveCount(0);
  await expect(beacon(page, 'chat')).toContainText(/Calling again, 1 pulse lost.*Lost in the dark.*Shines in full: Bring in your bank file.*It called 5 times\. The last time: exit code 7\./s);
  await expect(beacon(page, 'workshop')).toContainText(/Asleep since.*2 pulses.*Until it wakes/s);
  // Only what sleeps can be put out.
  await expect(button(page, /^Put it out/)).toHaveCount(1);
  await button(page, 'Put it out, workshop').press('Enter');
  await expect(says(page)).toHaveText('Its light is out.');
  await expect(page.locator('.beacons > li')).toHaveCount(2);
});
test('let it call again: the lost pulse waits, and the page sees that it was heard without any event', async ({ page }) => {
  await open(page, 'beacons');
  await button(page, 'Let it call again, chat').press('Enter');
  await expect(says(page)).toHaveText('It calls again.');
  await expect(beacon(page, 'chat')).toContainText(/Calling again.*2 pulses/s);
  await expect(beacon(page, 'chat')).not.toContainText('lost');
  await expect(beacon(page, 'chat')).toContainText(/Awake.*Shines in full: Bring in your bank file.*0 pulses/s, { timeout: 9000 });
});
test('a beacon that fell silent says why, with its own limit', async ({ page }) => {
  await open(page, 'beacons', 'shop');
  await expect(beacon(page, 'workshop')).toContainText(/It fell silent.*12 pulses.*Until you let it call.*30 pulses in one hour\. It may be answering its own echo/s);
  await page.evaluate(() => { window.mock.store.project('shop').listeners[0]!.limit = 5; });
  await expect(beacon(page, 'workshop')).toContainText('5 pulses in one hour.');
});
test('without a connection a beacon can not be told anything', async ({ page }) => {
  await open(page, 'beacons');
  await set(page, { offline: true });
  await expect(button(page, 'Let it call again, chat')).toBeDisabled();
  await expect(button(page, 'Put it out, workshop')).toBeDisabled();
});
