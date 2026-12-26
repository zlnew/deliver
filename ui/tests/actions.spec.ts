import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { button, drift, heading, hold, live, main, says, set, signedIn } from './helpers.ts';

/** Everything that the owner can do: it works, it is refused, no answer comes, and something changed first. */
const open = async (page: Page, hash: string): Promise<void> => {
  await signedIn(page, `expenses/${hash}`);
  await live(page);
};
const task = (page: Page, key: string) => page.evaluate((k) => { const t = window.mock.store.task('expenses', k); return { state: t.state, needs: t.needs_new_work, rev: t.rev, mode: t.grant?.mode ?? null }; }, key);
const plan = (page: Page) => page.evaluate(() => window.mock.store.spec('expenses', 'SPEC-004').status);
const decisions = (page: Page) => page.evaluate(() => window.mock.store.events('expenses').filter((e) => e.actor === 'you').map((e) => e.type));
const aside = (page: Page) => page.locator('aside');
const dialog = (page: Page) => page.getByRole('dialog');
const PLAN = /ignite cycle 2/i;
const YES = /^(Hold to give it light|I see it, give it light)$/;

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height } });

    test('approve a plan: hold, and it is a star', async ({ page }) => {
      await open(page, 'plan/SPEC-004');
      await expect(button(page, PLAN)).toBeInViewport();
      await hold(page, PLAN);
      await expect(says(page)).toHaveText('A star is born. It is dark until the first signal.');
      expect(await plan(page)).toBe('APPROVED');
      await expect(main(page)).toContainText('A dark star, 0 of 3 planets lit.');
      await expect(heading(page)).toBeFocused();
      await expect(button(page, PLAN)).toHaveCount(0);
    });
    test('say yes to a task: hold, and it landed', async ({ page }) => {
      await open(page, 'task/TASK-004');
      await expect(button(page, YES)).toBeInViewport();
      await hold(page, YES);
      await expect(says(page)).toHaveText('You saw it, and it crossed the horizon.');
      expect(await task(page, 'TASK-004')).toMatchObject({ state: 'DELIVERED', mode: 'HUMAN_APPROVED' });
      await expect(main(page)).toContainText(/A yes from you.*Crossed with all its light and a yes from you/s);
      await expect(heading(page)).toBeFocused();
    });
    test('ask for a new version: only with words, which the page then shows', async ({ page }) => {
      await open(page, 'task/TASK-004');
      await button(page, 'Still dark, launch again').click();
      await dialog(page).getByRole('button', { name: 'Launch again' }).click();
      await expect(dialog(page).getByRole('alert')).toHaveText('Silence says nothing. Write a few words.');
      const field = page.getByLabel('The next launch starts from exactly these words');
      await expect(field).toBeFocused();
      await field.fill('The numbers jump. Keep them still.');
      await dialog(page).getByRole('button', { name: 'Launch again' }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(main(page)).toContainText(/You asked for a new launch\..*What you said.*The numbers jump/s);
      expect(await task(page, 'TASK-004')).toMatchObject({ state: 'OPEN', needs: true });
      // Without new work there is nothing to trust either.
      await expect(button(page, 'Let it cross in the dark')).toHaveCount(0);
    });
    test('let it cross without proof: says what is missing, only with words', async ({ page }) => {
      await open(page, 'task/TASK-005');
      await button(page, 'Let it cross in the dark').click();
      await expect(dialog(page)).toContainText(/The page opens in 0\.5 seconds.*Eclipsed.*nothing else\. Never shown.*This is launch \w{64}/s);
      await dialog(page).getByRole('button', { name: 'Let it cross in the dark' }).click();
      await expect(dialog(page).getByRole('alert')).toHaveText('Silence says nothing. Write a few words.');
      await page.getByLabel('Why do you trust it?').fill('I tried it on my own phone.');
      await dialog(page).getByRole('button', { name: 'Let it cross in the dark' }).click();
      await expect(says(page)).toHaveText('It crossed in the dark, on your word.');
      expect(await task(page, 'TASK-005')).toMatchObject({ state: 'DELIVERED', mode: 'HUMAN_OVERRIDE' });
      await expect(main(page)).toContainText(/Trust is not light.*Eclipsed.*Crossed on your word, in the dark/s);
      await page.getByRole('link', { name: /^See it there, GRT-/ }).click();
      await expect(main(page).locator('details[open]')).toContainText(/What stayed dark.*Eclipsed: The page opens.*No signal: The work does/s);
    });
    test('reject, and call off', async ({ page }) => {
      await open(page, 'task/TASK-004');
      await button(page, 'Let it burn up').click();
      await dialog(page).getByRole('button', { name: 'Let it burn up' }).click();
      await expect(says(page)).toHaveText('It burned up. It never counts.');
      expect(await task(page, 'TASK-004')).toMatchObject({ state: 'REJECTED' });
      await expect(aside(page).getByRole('button')).toHaveCount(0);
      await page.evaluate(() => { location.hash = '#/expenses/task/TASK-005'; });
      await button(page, 'Let it drift').click();
      await dialog(page).getByRole('button', { name: 'Let it drift' }).click();
      await expect(dialog(page).getByRole('alert')).toBeVisible();
      await page.getByLabel('Why?').fill('Nobody has that phone.');
      await dialog(page).getByRole('button', { name: 'Let it drift' }).click();
      await expect(heading(page)).toBeFocused();
      await expect(main(page)).toContainText('Adrift, nobody waits for it.');
      expect(await task(page, 'TASK-005')).toMatchObject({ state: 'CANCELED' });
    });
    test('move a task to the changed plan', async ({ page }) => {
      await drift_(page);
      const checks = aside(page).getByRole('checkbox');
      await expect(checks).toHaveCount(5);
      // Those that it had are chosen already, and what changed in them is marked.
      await expect(aside(page).getByRole('checkbox', { checked: true })).toHaveCount(2);
      await expect(aside(page).locator('ins').filter({ hasText: 'feels calm' })).toBeVisible();
      await aside(page).getByRole('checkbox', { checked: true }).first().uncheck();
      await expect(aside(page)).toContainText('Choose at least 2, as many as it had.');
      await expect(button(page, 'Send it to cycle 2')).toBeDisabled();
      await checks.first().check();
      await button(page, 'Send it to cycle 2').click();
      await expect(says(page)).toHaveText('It flies to cycle 2. It needs a new launch.');
      expect(await task(page, 'TASK-004')).toMatchObject({ state: 'OPEN', rev: 2 });
      await expect(main(page)).toContainText('Still on the ground.');
      await expect(main(page)).toContainText('The old and the new totals are equal');
    });
    test('check all records: no crack, and then a crack in one that somebody changed', async ({ page }) => {
      await open(page, 'records');
      await button(page, 'Look for cracks').click();
      await expect(main(page).getByRole('status')).toContainText('No crack. All 4 crossings are as they happened.');
      await page.evaluate(() => { window.mock.store.project('expenses').grants[1]!.artifact_hash = 'f'.repeat(64); });
      await button(page, 'Look for cracks').click();
      await expect(main(page).getByRole('alert')).toContainText('There is a crack. GRT-002 was changed after it crossed.');
      await expect(main(page).locator('summary').filter({ hasText: 'This one was changed' })).toHaveCount(1);
      await expect(main(page)).not.toContainText('No crack');
    });
    test('beacons: add one, send the lost ones again, turn one off for good', async ({ page }) => {
      await open(page, 'beacons');
      await button(page, 'Send them out again').click();
      await expect(says(page)).toHaveText('2 pulses on the way again.');
      await expect(button(page, 'Send them out again')).toHaveCount(0);
      const add = button(page, 'Light this beacon');
      await add.click();
      await expect(page.getByLabel('Address')).toBeFocused();
      await expect(main(page).getByRole('alert').first()).toHaveText('Write the whole address, beginning with https://');
      await page.getByLabel('Address').fill('http://new.example/hook');
      await page.getByLabel('Name of the variable').fill('not a name');
      await add.click();
      await expect(main(page).getByRole('alert')).toContainText(['has to begin with https://', 'Never the secret itself.']);
      await page.getByLabel('Address').fill('https://new.example/hook');
      await page.getByLabel('Name of the variable').fill('NEW_SECRET');
      await page.getByRole('checkbox', { name: 'A nebula appears' }).check();
      await add.click();
      const hook = page.locator('.beacons > li').filter({ hasText: 'new.example' });
      await expect(hook).toContainText(/Listening.*Something crosses the horizon, or a nebula appears.*NEW_SECRET/s);
      expect(await page.evaluate(() => window.mock.store.project('expenses').hooks.at(-1)!.secret_ref)).toBe('env:NEW_SECRET');
      await button(page, 'Silence it, new.example').click();
      await expect(dialog(page)).toContainText('It never calls again.');
      await button(page, 'Let it call').click();
      await expect(button(page, 'Silence it, new.example')).toBeFocused();
      await page.keyboard.press('Enter');
      await button(page, 'Silence it forever').click();
      await expect(hook).toContainText(/Silent.*Silent forever/s);
      await expect(dialog(page)).toHaveCount(0);
    });
  });
}
async function drift_(page: Page): Promise<void> {
  await open(page, 'task/TASK-004');
  await drift(page);
  // The page was about something else a moment ago.
  await button(page, 'Look again').click();
  await expect(heading(page)).toBeFocused();
  await live(page);
}

/** Where each action is, and how it is done, up to its last button. */
const ACTIONS: [name: string, at: string, act: (page: Page) => Promise<void>, done: string][] = [
  ['approve a plan', 'plan/SPEC-004', (page) => hold(page, PLAN), 'spec.approved'],
  ['say yes', 'task/TASK-004', (page) => hold(page, YES), 'attention.resolved'],
  ['ask for a new version', 'task/TASK-004', async (page) => { await button(page, /^Still dark/).click(); await page.getByRole('textbox').fill('Calmer.'); await dialog(page).getByRole('button', { name: 'Launch again' }).click(); }, 'attention.resolved'],
  ['reject', 'task/TASK-004', async (page) => { await button(page, 'Let it burn up').click(); await dialog(page).getByRole('button', { name: 'Let it burn up' }).click(); }, 'attention.resolved'],
  ['land without proof', 'task/TASK-005', async (page) => { await button(page, 'Let it cross in the dark').click(); await page.getByRole('textbox').fill('I saw it.'); await dialog(page).getByRole('button', { name: 'Let it cross in the dark' }).click(); }, 'none'],
  ['call off', 'task/TASK-005', async (page) => { await button(page, 'Let it drift').click(); await page.getByRole('textbox').fill('Late.'); await dialog(page).getByRole('button', { name: 'Let it drift' }).click(); }, 'task.canceled'],
  ['send again', 'beacons', (page) => button(page, 'Send them out again').click(), 'webhook.flushed'],
  ['turn off', 'beacons', async (page) => { await button(page, 'Silence it, chat.example').click(); await button(page, 'Silence it forever').click(); }, 'webhook.removed'],
  ['add a beacon', 'beacons', async (page) => { await page.getByLabel('Address').fill('https://a.example/b'); await page.getByLabel('Name of the variable').fill('S'); await button(page, 'Light this beacon').click(); }, 'webhook.added'],
  ['check all records', 'records', (page) => button(page, 'Look for cracks').click(), 'none'],
];
for (const [name, at, act, done] of ACTIONS) {
  test(`${name}: refused, it says why and nothing happened`, async ({ page }) => {
    await open(page, at);
    const before = await decisions(page);
    await set(page, { writeFault: 'conflict' });
    await act(page);
    const alert = page.getByRole('alert').filter({ hasText: 'It did not happen. Somebody changed this first. You see how it is now.' });
    await expect(alert).toHaveCount(1);
    await expect(alert).toBeInViewport();
    expect(await decisions(page)).toEqual(before);
    // It can be done again right away.
    await live(page);
    await expect(says(page)).toBeEmpty();
  });
  test(`${name}: no answer, it can be sent again and counts once`, async ({ page }) => {
    await open(page, at);
    const before = await decisions(page);
    const landed = () => page.evaluate(() => window.mock.store.project('expenses').grants.length);
    const records = await landed();
    await set(page, { writeFault: 'lost-reply' });
    await act(page);
    const alert = page.getByRole('alert').filter({ hasText: 'No echo came back. Nobody knows if it arrived.' });
    await expect(alert).toHaveCount(1);
    await expect(alert).toBeInViewport();
    await alert.getByRole('button', { name: 'Send it again' }).click();
    await expect(alert).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    if (name === 'check all records') await expect(main(page).getByRole('status')).toContainText('No crack.');
    else await expect(says(page)).not.toBeEmpty();
    if (done !== 'none') expect((await decisions(page)).slice(before.length).filter((t) => t === done)).toHaveLength(1);
    expect(await landed() - records).toBe(name === 'say yes' || name === 'land without proof' ? 1 : 0);
  });
}
test('move to the changed plan: refused, and no answer', async ({ page }) => {
  await drift_(page);
  await set(page, { writeFault: 'conflict' });
  await button(page, 'Send it to cycle 2').click();
  await expect(aside(page).getByRole('alert')).toContainText('It did not happen.');
  expect(await task(page, 'TASK-004')).toMatchObject({ rev: 1 });
  await live(page);
  await set(page, { writeFault: 'lost-request' });
  await button(page, 'Send it to cycle 2').click();
  await button(page, 'Send it again').click();
  await expect(says(page)).toContainText('It flies to cycle 2.');
  expect(await task(page, 'TASK-004')).toMatchObject({ rev: 2 });
});

test('a draft that changes while somebody reads can not be approved unseen', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  // The same revision, with another text.
  await page.evaluate(() => { const s = window.mock.store; s.project('expenses').specs[3]!.revs[1]!.content += '\n- And it costs money.'; s.happen('expenses', 'spec.updated', 'SPEC-004'); });
  await expect(aside(page).getByRole('alert')).toContainText('This star changed while you were reading.');
  await expect(button(page, PLAN)).toHaveCount(0);
  await button(page, 'Look again').click();
  await expect(main(page)).toContainText('And it costs money.');
  await hold(page, PLAN);
  await expect(says(page)).toContainText('A star is born.');
});
test('a draft that changed a moment ago, before the page heard of it, is not approved either', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await page.evaluate(() => { window.mock.store.project('expenses').specs[3]!.revs[1]!.content += '\n- And it costs money.'; });
  await hold(page, PLAN);
  await expect(aside(page)).toContainText('This star changed while you were reading.');
  expect(await plan(page)).toBe('DRAFT');
  await expect(main(page)).toContainText('And it costs money.');
});
test('a new launch while somebody writes why they trust the old one', async ({ page }) => {
  await open(page, 'task/TASK-005');
  await button(page, 'Let it cross in the dark').click();
  await page.getByRole('textbox').fill('I saw it.');
  await page.evaluate(() => window.mock.store.launch('expenses', 'TASK-005', 'worker-c', 'Something else'));
  await expect(dialog(page).getByRole('alert')).toContainText('This probe moved while you were writing.');
  await expect(dialog(page).getByRole('button', { name: 'Let it cross in the dark' })).toBeDisabled();
  await button(page, 'Turn back').click();
  await expect(aside(page).getByRole('alert')).toContainText('This probe changed while you were reading.');
  await button(page, 'Look again').click();
  await button(page, 'Let it cross in the dark').click();
  // The words are still there.
  await expect(page.getByRole('textbox')).toHaveValue('I saw it.');
});
test('a new launch a moment ago, before the page heard of it, does not land unseen', async ({ page }) => {
  await open(page, 'task/TASK-005');
  await button(page, 'Let it cross in the dark').click();
  await page.getByRole('textbox').fill('I saw it.');
  await page.evaluate(() => { window.mock.store.find('expenses', 'TASK-005').artifact_hash = 'e'.repeat(64); });
  await dialog(page).getByRole('button', { name: 'Let it cross in the dark' }).click();
  await expect(aside(page)).toContainText('This probe changed while you were reading.');
  expect(await task(page, 'TASK-005')).toMatchObject({ state: 'OPEN' });
});
test('a proof that fails while somebody writes why they trust the work, or a moment ago', async ({ page }) => {
  await open(page, 'task/TASK-005');
  await button(page, 'Let it cross in the dark').click();
  await page.getByRole('textbox').fill('I saw it.');
  // The same work, another result.
  await page.evaluate(() => window.mock.store.show('expenses', 'TASK-005', 1, false, 'checker', 'It loses a file'));
  await expect(dialog(page).getByRole('alert')).toContainText('This probe moved while you were writing.');
  await expect(dialog(page).getByRole('button', { name: 'Let it cross in the dark' })).toBeDisabled();
  await button(page, 'Turn back').click();
  await button(page, 'Look again').click();
  await button(page, 'Let it cross in the dark').click();
  // Before the page heard of it.
  await page.evaluate(() => { const { store } = window.mock; const happen = store.happen; store.happen = () => null as never; store.show('expenses', 'TASK-005', 1, true, 'checker', 'Fine again'); store.happen = happen; });
  await dialog(page).getByRole('button', { name: 'Let it cross in the dark' }).click();
  await expect(aside(page)).toContainText('This probe changed while you were reading.');
  expect(await task(page, 'TASK-005')).toMatchObject({ state: 'OPEN' });
});
test('the plan changes once more while somebody chooses the checks', async ({ page }) => {
  await drift_(page);
  await expect(button(page, 'Send it to cycle 2')).toBeEnabled();
  await page.evaluate(() => {
    const { store } = window.mock;
    const old = store.spec('expenses', 'SPEC-002');
    store.draft('expenses', { title: old.title, by: 'worker-b', content: old.content, reqs: old.reqs.map((r) => ({ name: r.lineage_id.split('/')[1]!, title: r.title, body: r.body, checks: r.criteria.map((c) => ({ name: c.lineage_id.split('/')[2]!, kind: c.kind, text: `${c.description} at night` })) })) }, 'SPEC-002');
    store.approve('expenses', 'SPEC-002', 3);
  });
  await expect(aside(page).getByRole('alert')).toContainText('This probe changed while you were reading.');
  await expect(aside(page).getByRole('button', { name: /^Send it to/ })).toHaveCount(0);
  await button(page, 'Look again').click();
  await button(page, 'Send it to cycle 3').click();
  await expect(says(page)).toContainText('It flies to cycle 3.');
});
test('a plan says that a proof failed', async ({ page }) => {
  await open(page, 'plan/SPEC-002');
  await expect(main(page)).toContainText(/The page is fast.*Eclipsed: Opens in 0\.9 seconds on the old phone\./s);
});
test('somebody else said yes first: the page shows it, and nothing is left to press', async ({ page }) => {
  await open(page, 'task/TASK-004');
  await page.evaluate(() => { window.mock.store.decide('expenses', 'ATN-001', { decision: 'APPROVE', confirm: true }); window.mock.store.project('expenses').grants.at(-1)!.approved_by = 'le\u0430'; });
  await expect(main(page)).toContainText(/Crossed the horizon\..*A yes from le\u0430.*Crossed with all its light and a yes from le\u0430/s);
  await expect(main(page).getByRole('img', { name: /another alphabet/ })).toHaveCount(2);
  await expect(aside(page).getByRole('button')).toHaveCount(0);
});
test('a copy that is not the work can not get a yes, but can be sent back', async ({ page }) => {
  await signedIn(page, 'expenses/now');
  await live(page);
  await page.evaluate(() => { window.mock.store.find('expenses', 'TASK-004').file!.text = 'Something else'; location.hash = '#/expenses/task/TASK-004'; });
  await expect(main(page)).toContainText('This is not the work that was handed in.');
  await expect(button(page, YES)).toBeDisabled();
  await expect(button(page, 'Still dark, launch again')).toBeEnabled();
});
test('approving a changed plan says first which tasks stop', async ({ page }) => {
  await open(page, 'plan/SPEC-002');
  await page.evaluate(() => { window.mock.store.draft('expenses', { title: 'Monthly totals in a blink', by: 'worker-b', content: 'Less', reqs: [{ name: 'fast', title: 'The page is fast', checks: [{ name: 'speed', text: 'The page opens in 1 second.' }] }] }, 'SPEC-002'); });
  await expect(aside(page)).toContainText(/3 probes would lose the way.*Show totals while they load/s);
  await button(page, 'Look again').click();
  await hold(page, PLAN);
  await expect(says(page)).toHaveText('The star changed. 3 probes wait for you to decide.');
});

test('a short press does nothing by itself; a second one confirms', async ({ page }) => {
  await open(page, 'task/TASK-004');
  await button(page, YES).click();
  await expect(button(page, 'Press again to give your light')).toBeVisible();
  expect(await task(page, 'TASK-004')).toMatchObject({ state: 'NEEDS_ATTENTION' });
  await button(page, 'Press again to give your light').click();
  await expect(says(page)).toHaveText('You saw it, and it crossed the horizon.');
});
test('letting go too early is not a yes', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await button(page, PLAN).hover();
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await page.waitForTimeout(900);
  expect(await plan(page)).toBe('DRAFT');
});
test('the keyboard says yes with one press', async ({ page }) => {
  await open(page, 'plan/SPEC-004');
  await button(page, PLAN).press('Enter');
  await expect(says(page)).toContainText('A star is born.');
});
test('with less motion one press is enough, and the button says so', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'plan/SPEC-004');
  await button(page, 'Ignite cycle 2').click();
  await expect(says(page)).toContainText('A star is born.');
});
test.describe('by touch', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('two taps say yes, and a dialog works', async ({ page }) => {
    await open(page, 'task/TASK-004');
    await button(page, YES).tap();
    await button(page, 'Press again to give your light').tap();
    await expect(says(page)).toHaveText('You saw it, and it crossed the horizon.');
    await page.evaluate(() => { location.hash = '#/expenses/task/TASK-005'; });
    await button(page, 'Let it drift').tap();
    await page.getByRole('textbox').fill('Late.');
    await dialog(page).getByRole('button', { name: 'Let it drift' }).tap();
    await expect(says(page)).toHaveText('It drifts now.');
  });
});
test('without a connection nothing can be sent', async ({ page }) => {
  await open(page, 'task/TASK-004');
  await set(page, { offline: true });
  for (const name of [YES, 'Still dark, launch again', 'Let it burn up', 'Let it drift']) await expect(button(page, name)).toBeDisabled();
  await set(page, { offline: false });
  await live(page);
  await expect(button(page, YES)).toBeEnabled();
});
