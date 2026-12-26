/** Screens and states exercised by the accessibility and overflow checks in shoot.mjs. */
const WIDTHS = [[390, 844], [1280, 800]];
/** A small phone, a phone on its side, a tablet, and twice the text size. */
const EDGES = [[320, 640], [844, 390], [820, 1180], [390, 844, 'text200']];

const mock = (fn, arg) => (page) => page.evaluate(fn, arg);
const offline = mock(() => { window.mock.controls.offline = true; });
const wait = (text) => (page) => page.getByText(text).first().waitFor();
const steps = (...list) => async (page) => { for (const s of list) await s(page); };

/** [file name, screen, state, hash, options, action] */
export const SHOTS = [
  ['sky', 'Sky', 'Nothing yet', 'billing/now'],
  ['stars', 'Stars', 'Nothing yet', 'billing/plans'],
  ['horizon', 'Horizon', 'Nothing yet', 'billing/records'],
  ['beacons', 'Beacons', 'Nothing yet', 'billing/beacons'],
  ['beacons-full', 'Beacons', 'With data', 'expenses/beacons'],
  ['beacons-silent', 'Beacons', 'One fell silent', 'shop/beacons'],
  ['sky-full', 'Sky', 'With data', 'expenses/now'],
  ['stars-full', 'Stars', 'With data', 'expenses/plans'],
  ['horizon-full', 'Horizon', 'One record open', 'expenses/records/GRT-001'],
  ['plan', 'Plan', 'A rising star', 'expenses/plan/SPEC-002'],
  ['plan-draft', 'Plan', 'A changed draft to approve', 'expenses/plan/SPEC-004'],
  ['plan-fate', 'Plan', 'All choices for a proposed star', 'expenses/plan/SPEC-004', {}, (page) => page.getByRole('button', { name: 'Decide its fate' }).click()],
  ['plan-sent-back', 'Plan', 'Sent back with words', 'expenses/plan/SPEC-007'],
  ['plan-faded', 'Plan', 'Rejected with words', 'expenses/plan/SPEC-006'],
  ['plan-writing', 'Plan', 'Not proposed yet', 'expenses/plan/SPEC-009'],
  ['task-asks', 'Task', 'It asks something', 'expenses/task/TASK-007'],
  ['task-fate', 'Task', 'All choices for work that waits', 'expenses/task/TASK-004', {}, (page) => page.getByRole('button', { name: 'Say what you see' }).click()],
  ['task-yes', 'Task', 'Needs your eyes', 'expenses/task/TASK-004'],
  ['task-failed', 'Task', 'A check failed', 'expenses/task/TASK-005'],
  ['task-light', 'Task', 'What was seen', 'expenses/task/TASK-001', {}, (page) => page.getByRole('button', { name: /^See the light: Three/ }).click()],
  ['task-picture', 'Task', 'A picture of what was seen', 'expenses/task/TASK-002', {}, async (page) => { await page.getByRole('button', { name: /^See the light/ }).first().click(); await page.locator('dialog img').waitFor(); }],
  ['task-shadow', 'Task', 'What was seen of a failed proof', 'expenses/task/TASK-005', {}, (page) => page.getByRole('button', { name: /^See the shadow/ }).click()],
  ['task-words', 'Task', 'No light was kept', 'expenses/task/TASK-003', {}, (page) => page.getByRole('button', { name: /^Only words/ }).first().click()],
  ['task-landed', 'Task', 'Landed', 'expenses/task/TASK-003'],
  ['task-moved', 'Task', 'The plan changed', 'shop/task/TASK-1112'],
  ['task-accept', 'Task', 'Let it cross without proof', 'expenses/task/TASK-005', {}, (page) => page.getByRole('button', { name: 'Let it cross in the dark' }).click()],
  ['task-refused', 'Task', 'A yes that was refused', 'expenses/task/TASK-004', {}, steps(mock(() => { window.mock.controls.writeFault = 'conflict'; }), (page) => page.getByRole('button', { name: 'Say what you see' }).click(), (page) => page.getByRole('button', { name: /^Let it burn up/ }).click(), (page) => page.getByRole('dialog').getByRole('button', { name: 'Let it burn up', exact: true }).click(), wait('It did not happen.'))],
  ['sky-many', 'Sky', 'Many plans and tasks', 'shop/now'],
  ['lost', 'Empty space', 'No such page', 'billing/nowhere'],
  ['help', 'Help', 'Open', 'billing/plans', {}, (page) => page.keyboard.press('?')],
  ['help-end', 'Help', 'The end of it', 'billing/plans', {}, async (page) => { await page.keyboard.press('?'); await page.getByRole('button', { name: 'Return to the sky' }).scrollIntoViewIfNeeded(); }],
  ['offline', 'Connection', 'Offline', 'billing/plans', {}, steps(offline, wait('You are out of reach.'))],
  ['new-version', 'New version', 'Ready', 'billing/plans', {}, mock(() => { window.mock.updates.ready = true; })],
  ['sign-in', 'Sign in', 'First visit', '', { token: false }],
  ['sign-in-refused', 'Sign in', 'Token refused', '', { token: false }, async (page) => { await page.getByLabel(/access token/).fill('expired'); await page.getByRole('button', { name: 'Open the sky' }).click(); await page.getByRole('alert').waitFor(); }],
  ['start-offline', 'Start', 'Offline', 'billing/now', { offline: true }],
  ['start-failed', 'Start', 'The server has a problem', 'billing/now', { scenario: 'failing' }],
  ['no-projects', 'Start', 'No projects', '', { scenario: 'empty-db' }],
  ['unknown-project', 'Start', 'No such galaxy, with a letter from another alphabet', 'p%D0%B0yments/now'],
];
export const JOBS = SHOTS.flatMap((shot) => [...WIDTHS, ...EDGES].map((size) => [shot, size]));
export const pictureName = ([name], [width, height, mode]) => `${name}-${width}${height < 500 ? '-landscape' : ''}${mode ? `-${mode}` : ''}`;

/** Opens a page in the state of the shot. The caller takes the picture and closes the context. */
export async function openShot(browser, origin, [, , , hash, options = {}, action], [width, height, mode], onError) {
  const context = await browser.newContext({ timezoneId: 'Asia/Jakarta', locale: 'en-US', bypassCSP: true, viewport: { width, height }, ...(width < 900 ? { isMobile: true, hasTouch: true } : {}) });
  try {
    if (options.token !== false) await context.addInitScript(() => sessionStorage.getItem('novalit.token') ?? sessionStorage.setItem('novalit.token', 'demo-token'));
    if (mode === 'text200') await context.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => onError(e.message));
    const query = new URLSearchParams({ latency: '0' });
    if (options.scenario) query.set('scenario', options.scenario);
    if (options.offline) query.set('offline', '1');
    await page.goto(`${origin}/?${query}${hash ? `#/${hash}` : ''}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(450);
    if (action) {
      await action(page);
      await page.waitForTimeout(500);
    }
    return page;
  } catch (e) {
    await context.close();
    throw e;
  }
}
