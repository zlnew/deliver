import { LOOKS_DIFFERENT } from '../tests/node.mjs';

/** Every screen and state of the mockup's evidence script and how to get there. `shoot.mjs` makes the
 *  evidence of this folder with it; `tests/visual/` compares this folder with the mockup. */
export const WIDTHS = [[390, 844], [820, 1180], [1440, 900]];

const click = (name, role = 'button') => (page) => page.getByRole(role, { name, exact: false }).first().click();
const opened = (text) => (page) => page.locator('summary', { hasText: text }).filter({ visible: true }).first().click();
const mock = (fn, arg) => (page) => page.evaluate(fn, arg);
/** What replaced something, in the middle of the picture. */
const middle = (selector) => (page) => page.locator(selector).filter({ visible: true }).first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
/** The end of something, where the page or the window that holds it ends. */
const end = (selector) => (page) => page.locator(selector).filter({ visible: true }).last().evaluate((e) => e.scrollIntoView({ block: 'end' }));
const steps = (...list) => async (page) => { for (const s of list) await s(page); };
const settle = (ms = 420) => (page) => page.waitForTimeout(ms);
const review = async (page) => page.locator('.ticket footer button.primary').first().click();
const choices = click('Other choices');
const confirm = (name) => (page) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
const explain = (name) => (page) => page.locator('main > div:not([inert])').getByRole('button', { name }).first().click();
const figure = (page) => page.locator('figure').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
const pick = (name) => (page) => page.getByRole('radio', { name }).check();

const offline = mock(() => { window.mock.controls.offline = true; });
const slowDrop = mock(() => { window.mock.controls.latency = 4000; window.mock.controls.drop(); });
const newVersion = mock(() => { window.mock.updates.ready = true; });
/** Brings the section "The submitted file" to the top. In a review it is open already. */
const file = async (page) => {
  const part = page.locator('details:has(> summary)', { has: page.getByText('The submitted file', { exact: true }) }).filter({ visible: true }).last();
  await part.evaluate((e) => { e.open = true; });
  await page.waitForTimeout(300);
  await part.evaluate((e) => e.scrollIntoView({ block: 'start' }));
};
/** The same, further down: the integrity line and the content. */
const content = async (page) => {
  await file(page);
  await page.locator('.proof').filter({ visible: true }).last().evaluate((e) => e.scrollIntoView({ block: 'start' }));
};

/** A harmless-looking mass, and after it the line that matters. */
const HIDES_ONE = `${'a\u200b'.repeat(6000)}\n${'a\u200b\n'.repeat(1200)}pay \u202E321\u202C euro\n`;
const ROWS = Array.from({ length: 4120 }, (_, i) => `rule ${i + 1}: pay out at most ${(i * 37) % 900} euro\n`).join('');
const goTo = (line) => async (page) => {
  const field = page.locator('.file .pager input').filter({ visible: true }).first();
  await field.fill(String(line));
  await field.press('Enter');
};
/** The whole file is another one than the review compared, and the next answer about the review waits. */
const changedCopy = mock(() => {
  const { store, controls } = window.mock;
  const read = store.wholeFile.bind(store);
  store.wholeFile = (...at) => {
    store.spoilFile('billing', 'TASK-003', 'rule 300', 'RULE 300');
    controls.gate = new Promise(() => {});
    return read(...at);
  };
});

/** The agent of ATN-003 hands in a file that looks different from what a program reads. */
const looksDifferent = (text = LOOKS_DIFFERENT) => steps(mock(({ text, uri, summary }) => {
  const { store } = window.mock;
  const p = store.project('billing');
  store.bind(p, 'TASK-003', uri, { text, media: 'text/plain', summary });
  store.move(p, 'TASK-003', 'NEEDS_ATTENTION');
}, { text, uri: 'billing://artifacts/p\u0430yee-rules.txt', summary: 'I wrote the payout rules. All \u202egood\u200b.' }), settle(500));

/** [file name, screen, state, hash, options, action]. The rows of the mockup are its own, letter by
 *  letter (tests/unit/shots.spec.ts). `NEW` names the ones it does not have. */
export const SHOTS = [
  ['signin', 'Sign-in', 'signed out', '', { token: false }],
  ['signin-refused', 'Sign-in', 'token refused', '', { token: false }, steps((p) => p.locator('#token').fill('expired'), click('Sign in'), settle())],
  ['signin-demo-offline', 'Sign-in', 'demo cannot be reached', '', { token: false }, steps(mock(() => { window.mock.controls.offline = true; }), click('Open the demo'), settle())],
  ['guide-1', 'First-run guide', 'step 1, opens by itself', 'billing/attention', { guide: true }],
  ['guide-2', 'First-run guide', 'step 2', 'billing/attention', { guide: true }, steps(click('Next'), settle())],
  ['guide-3', 'First-run guide', 'step 3', 'billing/attention', { guide: true }, steps(click('Next'), click('Next'), settle())],
  ['guide-4', 'First-run guide', 'step 4', 'billing/attention', { guide: true }, steps(click('Next'), click('Next'), click('Next'), settle())],
  ['help', 'Help', 'how work moves', 'billing/attention', {}, steps((p) => p.keyboard.press('?'), settle())],
  ['help-words', 'Help', 'list of words', 'billing/attention', {}, steps((p) => p.keyboard.press('?'), settle(), (p) => p.locator('[data-term="outbox"]').evaluate((e) => e.scrollIntoView({ block: 'start' })))],
  ['help-counters', 'Help', 'numbers in the menu', 'billing/attention', {}, steps((p) => p.keyboard.press('?'), settle(), (p) => p.locator('#counters-title').evaluate((e) => e.scrollIntoView({ block: 'start' })))],
  ['help-search', 'Help', 'search', 'billing/attention', {}, steps((p) => p.keyboard.press('?'), (p) => p.getByLabel('Search words').fill('receipt'), settle())],
  ['help-no-match', 'Help', 'no word found', 'billing/attention', {}, steps((p) => p.keyboard.press('?'), (p) => p.getByLabel('Search words').fill('zebra'), settle())],
  ['word', 'Explained word', 'on a page', 'billing/tasks', {}, steps(explain('What is a task?'), settle())],
  ['word-bars', 'Explained word', 'check bars', 'billing/tasks', {}, steps(explain('What do the small'), settle())],
  ['word-number', 'Explained word', 'numbers such as TASK-002', 'billing/attention/ATN-002', {}, steps(explain('What is a number'), settle())],
  ['word-in-detail', 'Explained word', 'in a detail', 'billing/attention/ATN-002', {}, steps(explain('What are the checks?'), settle())],
  ['word-in-dialog', 'Explained word', 'inside a dialog', 'billing/attention/ATN-001', {}, steps(review, settle(), (p) => p.getByRole('dialog').getByRole('button', { name: 'What does “update' }).click(), settle())],
  ['session-ended', 'Sign-in', 'session ended by a 401', 'billing/tasks', {}, steps(mock(() => { window.mock.controls.next401 = true; window.mock.store.finishRunning('billing', true); }), settle(700))],
  ['switcher', 'Project switcher', 'open', 'billing/attention', {}, click('Switch project')],
  ['topbar-healthy', 'Connection', 'healthy: nothing is said', 'billing/attention/ATN-003'],
  ['connection-updating', 'Connection', 'updating', 'billing/attention/ATN-003', {}, steps(slowDrop, settle(2300))],
  ['connection-reconnecting', 'Connection', 'reconnecting', 'billing/attention/ATN-003', {}, steps(slowDrop, settle())],
  ['connection-offline', 'Connection', 'offline', 'billing/attention/ATN-003', {}, steps(offline, settle(1500))],
  ['connection-stale', 'Connection', 'out of date', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.decideElsewhere('billing', 'ATN-004'); }), settle(600))],
  ['connection-closed', 'Connection', 'offline, message closed', 'billing/attention/ATN-003', {}, steps(offline, settle(1500), click('Close this message'))],
  ['connection-dialog-healthy', 'Connection', 'explained, healthy (from Help)', 'billing/attention', {}, steps(click('Help'), settle(), click('Connection and sign-out'), settle())],
  ['connection-dialog-offline', 'Connection', 'explained, offline', 'billing/attention', {}, steps(offline, settle(1500), (p) => p.locator('header').getByRole('button', { name: /^Offline/ }).click(), settle())],
  ['connection-in-dialog', 'Connection', 'offline inside a decision', 'billing/attention/ATN-003', {}, steps(review, click('Continue'), settle(), offline, settle(1500))],
  ['connection-tasks', 'Connection', 'offline, two tasks selected', 'billing/tasks?state=READY', {}, steps((p) => p.getByLabel(/^Select .*TASK-007$/).check(), (p) => p.getByLabel(/^Select .*TASK-008$/).check(), offline, settle(1500))],
  ['connection-specs', 'Connection', 'offline, spec waiting for approval', 'billing/specs', {}, steps(offline, settle(1500))],

  ['attention', 'Review', 'list', 'billing/attention'],
  ['attention-filters', 'Review', 'filters open, one reason', 'billing/attention?reason=GATE_FAILED', {}, click('Search')],
  ['attention-no-match', 'Review', 'no matches', 'billing/attention?q=zebra', {}, click('Search')],
  ['attention-resolved', 'Review', 'resolved, one open', 'billing/attention?status=RESOLVED', {}, opened('Move disputed')],
  ['attention-empty', 'Review', 'empty queue', 'emergency/attention'],
  ['attention-skeleton', 'Review', 'loading skeleton', 'billing/attention', { latency: 4000, bootFast: true, wait: 700 }],
  ['attention-error', 'Review', 'load failed', 'billing/pulse', {}, steps(mock(() => { window.mock.controls.setScenario('failing'); }), click('Review', 'link'), settle(), (p) => p.evaluate(() => { location.hash = '#/billing/attention?status=RESOLVED'; }), settle())],
  ['attention-stale', 'Review', 'refresh failed, old data kept', 'billing/attention', {}, steps(mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.decideElsewhere('billing'); }), settle(600))],
  ['attention-offline', 'Review', 'offline, data kept', 'billing/attention', {}, steps(mock(() => { window.mock.controls.offline = true; }), settle(600))],
  ['offline-no-copy', 'Review', 'offline start, no copy', 'billing/attention', { offline: true }],
  ['offline-copy', 'Review', 'offline start, saved copy (server without token)', 'billing/attention', { auth: false, token: false }, steps(settle(500), async (p) => { await p.evaluate(() => { window.mock.controls.offline = true; }); await p.reload(); }, settle(700))],
  ['offline-copy-last', 'Review', 'offline start without a project in the address', 'billing/attention', { auth: false, token: false }, steps(settle(500), async (p) => { await p.evaluate(() => { window.mock.controls.offline = true; history.replaceState(null, '', '/'); }); await p.reload(); }, settle(700))],
  ['offline-copy-slow', 'Review', 'the server does not answer yet, saved copy', 'billing/attention', { auth: false, token: false }, steps(settle(500), async (p) => { await p.evaluate(() => history.replaceState(null, '', '/?auth=0&latency=90000#/billing/attention')); await p.reload(); }, settle(3700))],
  ['update-ready', 'New version', 'ready', 'billing/attention/ATN-003', {}, steps(newVersion, settle())],
  ['update-explained', 'New version', 'explained', 'billing/attention/ATN-003', {}, steps(newVersion, settle(), click('What is a new version'), settle())],
  ['update-loading', 'New version', 'loading', 'billing/attention/ATN-003', {}, steps(newVersion, mock(() => { window.mock.updates.loading = true; }), settle())],
  ['detail-drift', 'Review detail', 'spec changed', 'billing/attention/ATN-001'],
  ['detail-asked', 'Review detail', 'request open', 'billing/attention/ATN-002', {}, steps(opened('What was asked'), settle())],
  ['file-json', 'The submitted file', 'JSON', 'billing/attention/ATN-001', {}, content],
  ['file-code', 'The submitted file', 'code, changed since a check', 'billing/attention/ATN-002', {}, file],
  ['file-code-content', 'The submitted file', 'code, content', 'billing/attention/ATN-002', {}, content],
  ['file-long', 'The submitted file', 'long file, first 200 lines', 'billing/attention/ATN-003', {}, content],
  ['file-markdown', 'The submitted file', 'Markdown shown as plain text', 'billing/attention/ATN-004', {}, content],
  ['file-web', 'The submitted file', 'web address with an Open link', 'billing/attention/ATN-005', {}, file],
  ['file-binary', 'The submitted file', 'cannot be previewed, long name', 'billing/attention/ATN-008', {}, file],
  ['file-pdf', 'The submitted file', 'PDF, in a task', 'billing/tasks/TASK-006', {}, file],
  ['file-mismatch', 'The submitted file', 'fingerprint does not match', 'billing/attention/ATN-007', {}, content],
  ['file-mismatch-top', 'Review detail', 'file does not match: approving is blocked', 'billing/attention/ATN-007'],
  ['file-mismatch-dialog', 'Review dialog', 'file does not match: approve is off', 'billing/attention/ATN-007', {}, steps(review, settle())],
  ['file-mismatch-scenario', 'Review detail', 'dev panel scenario: files do not match', 'billing/attention/ATN-003', { scenario: 'mismatch' }],
  ['file-in-receipt', 'The submitted file', 'in a receipt', 'billing/ledger?task=TASK-010', {}, steps(opened('Receipt details'), settle(), file)],
  ['marks-top', 'Review detail', 'file looks different: name, line beside the decision', 'billing/attention/ATN-003', {}, steps(looksDifferent(), file)],
  ['marks-content', 'The submitted file', 'hidden characters and a letter from another alphabet', 'billing/attention/ATN-003', {}, steps(looksDifferent(), content)],
  ['marks-all', 'The submitted file', 'all 400 lines', 'billing/attention/ATN-003', {}, steps(looksDifferent(), click('See all lines'), settle(600))],
  ['marks-all-end', 'The submitted file', 'all 400 lines, a mark near the end', 'billing/attention/ATN-003', {}, steps(looksDifferent(), click('See all lines'), settle(600), (p) => p.locator('.file pre [role=img]').last().evaluate((e) => e.scrollIntoView({ block: 'center' })))],
  ['marks-failed', 'The submitted file', 'the whole file cannot be read', 'billing/attention/ATN-003', {}, steps(looksDifferent(), mock(() => { window.mock.controls.failNext = true; }), click('See all lines'), settle(600), middle('.file [role=alert]'))],
  ['marks-word', 'Explained word', 'hidden character', 'billing/attention/ATN-003', {}, steps(looksDifferent(), content, explain('What is a hidden character?'), settle())],
  ['marks-approve', 'Review dialog', 'confirm approve, file looks different', 'billing/attention/ATN-003', {}, steps(looksDifferent(), review, click('Continue'))],
  ['marks-approve-end', 'Review dialog', 'confirm approve, the line beside Approve', 'billing/attention/ATN-003', {}, steps(looksDifferent(), review, click('Continue'), settle(), end('dialog footer'))],
  ['marks-dock-end', 'Review detail', 'the line beside Make a decision', 'billing/attention/ATN-003', {}, steps(looksDifferent(), end('.ticket footer'))],
  ['marks-changed', 'The submitted file', 'the stored copy changed, the review is not read again yet', 'billing/attention/ATN-003', {}, steps(looksDifferent(), changedCopy, click('See all lines'), settle(600), middle('.file .proof'))],
  ['marks-many', 'The submitted file', 'thousands of hidden characters, and one line further down that changes the direction', 'billing/attention/ATN-003', {}, steps(looksDifferent(HIDES_ONE), click('See all lines'), settle(900), goTo(1202), middle('.file .at'))],
  ['many-lines', 'The submitted file', '4,120 lines, the second page', 'billing/attention/ATN-003', {}, steps(looksDifferent(ROWS), click('See all lines'), settle(600), click('Show the next'), settle(200), end('.file figure'))],
  ['many-lines-go', 'The submitted file', 'one line that somebody asked for', 'billing/attention/ATN-003', {}, steps(looksDifferent(ROWS), click('See all lines'), settle(600), goTo(2345), end('.file figure'))],
  ['many-lines-wrong', 'The submitted file', 'a line that is not there', 'billing/attention/ATN-003', {}, steps(looksDifferent(ROWS), click('See all lines'), settle(600), goTo(9999), end('.file figure'))],
  ['many-parts', 'The submitted file', 'one line that is longer than a page', 'billing/attention/ATN-003', {}, steps(looksDifferent('one long line '.repeat(9000)), end('.file figure'))],
  ['many-lines-approve', 'Review dialog', 'confirm approve, another page is on the screen', 'billing/attention/ATN-003', {}, steps(looksDifferent(ROWS), click('See all lines'), settle(600), goTo(2345), review, click('Continue'), settle(), end('dialog footer'))],
  ['marks-record', 'Exact text', 'record of the history with marks', 'billing/ledger/events', {}, steps(looksDifferent('one\n'), (p) => p.locator('details:has(.event) > summary').first().click(), settle(), opened('Show exact record'), settle(), figure)],
  ['detail-failed', 'Review detail', 'check failed, proof open', 'billing/attention/ATN-002', {}, steps(opened('Check results'), opened('Earlier results'), settle())],
  ['detail-high-risk', 'Review detail', 'high risk', 'billing/attention/ATN-003'],
  ['detail-borderline', 'Review detail', 'borderline', 'billing/attention/ATN-004'],
  ['detail-question', 'Review detail', 'question plus missing check', 'billing/attention/ATN-005'],
  ['detail-signoff', 'Review detail', 'needs sign-off', 'billing/attention/ATN-007'],
  ['detail-stale-check', 'Review detail', 'outdated check', 'billing/attention/ATN-008', {}, settle()],
  ['detail-no-file', 'Review detail', 'question, no file (Android report U01)', 'billing/attention/ATN-009'],
  ['detail-skeleton', 'Review detail', 'proof loading', 'billing/attention', {}, steps(mock(() => { window.mock.controls.latency = 4000; }), (p) => p.locator('[data-row="ATN-004"]').click(), settle(650))],
  ['review-choose', 'Review dialog', 'choose, check failed', 'billing/attention/ATN-002', {}, review],
  ['review-choose-no-file', 'Review dialog', 'choose, no file yet', 'billing/attention/ATN-009', {}, choices],
  ['review-answer', 'Review dialog', 'answer a question, answer missing', 'billing/attention/ATN-005', {}, steps(review, settle(), confirm('Answer and send back'))],
  ['review-approve', 'Review dialog', 'confirm approve', 'billing/attention/ATN-003', {}, steps(review, click('Continue'))],
  ['review-override', 'Review dialog', 'confirm override, comment missing', 'billing/attention/ATN-002', {}, steps(review, pick('Approve anyway'), click('Continue'), settle(), confirm('Approve anyway'))],
  ['review-changes', 'Review dialog', 'confirm ask for changes', 'billing/attention/ATN-003', {}, steps(review, pick('Ask for changes'), click('Continue'))],
  ['review-reject', 'Review dialog', 'confirm reject', 'billing/attention/ATN-003', {}, steps(review, pick('Reject the work'), click('Continue'))],
  ['review-repin', 'Review dialog', 'update to latest spec', 'billing/attention/ATN-001', {}, steps(review, settle())],
  ['review-repin-done', 'Review', 'after the update', 'billing/attention/ATN-001', {}, steps(review, settle(), (p) => p.getByRole('dialog').getByRole('button', { name: 'Update to latest spec', exact: true }).click(), settle(600))],
  ['review-conflict', 'Review dialog', '409 conflict', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'conflict'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle())],
  ['review-copy-broke', 'Review dialog', 'the stored copy breaks while approving', 'billing/attention/ATN-003', {}, steps(review, click('Continue'), (p) => p.getByRole('dialog').getByRole('textbox').fill('The totals are right.'), mock(() => { window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999'); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), settle(500))],
  ['review-file-changed', 'Review dialog', 'the file changes while approving', 'billing/attention/ATN-003', {}, steps(review, click('Continue'), (p) => p.getByRole('dialog').getByRole('textbox').fill('The totals are right.'), mock(() => { const p = window.mock.store.project('billing'); const t = p.tasks.find((x) => x.task_key === 'TASK-003'); t.artifact_hash = 'f'.repeat(64); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), settle(500))],
  ['pending', 'Review', 'pending decision after a lost request', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-request'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(600))],
  ['pending-changed', 'Review', 'pending decision, the file changed since', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-request'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(600), mock(() => { window.mock.controls.movingFile = true; window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), settle(500), middle('.pending'))],
  ['pending-broken', 'Review', 'pending decision, the stored copy is broken', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-request'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(600), mock(() => window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999')), click('Send again'), settle(500))],
  ['pending-unread', 'Review', 'pending decision, the review cannot be read again', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-request'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(600), mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), settle(500), middle('.pending'))],
  ['pending-overtaken', 'Review', 'pending decision, somebody else decided first', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-request'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('textbox').fill('The totals are right.'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(600), mock(() => { window.mock.store.decideElsewhere('billing', 'ATN-003'); }), settle(500), middle('.pending'))],
  ['pending-confirmed', 'Review', 'pending decision turned out saved', 'billing/attention/ATN-003', {}, steps(mock(() => { window.mock.controls.writeFault = 'lost-reply'; }), review, click('Continue'), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve and finish' }).click(), settle(700))],

  ['specs', 'Specs', 'draft', 'billing/specs'],
  ['specs-requirements', 'Specs', 'requirements, compared', 'billing/specs', {}, steps((p) => p.locator('.requirements').evaluate((e) => e.scrollIntoView()), settle())],
  ['specs-approved', 'Specs', 'approved revision, single spec', 'editorial/specs'],
  ['specs-approve', 'Specs', 'approve dialog', 'billing/specs', {}, steps(click('Approve this version'), settle())],
  ['specs-approved-report', 'Specs', 'approved, paused tasks', 'billing/specs', {}, steps(click('Approve this version'), settle(), (p) => p.getByRole('dialog').getByRole('button', { name: 'Approve this version' }).click(), settle(600))],
  ['specs-skeleton', 'Specs', 'loading skeleton', 'billing/specs', { latency: 4000, bootFast: true, wait: 700 }],
  ['specs-empty', 'Specs', 'empty project', 'billing/specs', { scenario: 'empty-project' }],
  ['references', 'References', 'list', 'billing/specs/references'],
  ['reference', 'References', 'one reference', 'billing/specs/references/REF-001', {}, settle()],

  ['tasks', 'Tasks', 'list', 'billing/tasks'],
  ['tasks-filters', 'Tasks', 'filters open', 'billing/tasks?state=ACTIVE', {}, click('Search')],
  ['tasks-selected', 'Tasks', 'two selected', 'billing/tasks?state=READY', {}, steps((p) => p.getByLabel(/^Select .*TASK-007$/).check(), (p) => p.getByLabel(/^Select .*TASK-008$/).check())],
  ['tasks-start', 'Tasks', 'start dialog', 'billing/tasks?state=READY', {}, steps((p) => p.getByLabel(/^Select .*TASK-007$/).check(), (p) => p.getByLabel(/^Select .*TASK-008$/).check(), click('Start 2 tasks'))],
  ['tasks-report', 'Tasks', 'start report, one blocked', 'billing/tasks?state=READY', {}, steps((p) => p.getByLabel(/^Select .*TASK-007$/).check(), (p) => p.getByLabel(/^Select .*TASK-008$/).check(), click('Start 2 tasks'), settle(), confirm('Start 2 tasks'), settle(600))],
  ['tasks-detail', 'Task detail', 'needs review', 'billing/tasks/TASK-002'],
  ['tasks-detail-done', 'Task detail', 'completed with override', 'billing/tasks/TASK-010', {}, steps(opened('Approved anyway'), settle())],
  ['tasks-cancel', 'Task detail', 'cancel dialog, reason missing', 'billing/tasks/TASK-009', {}, steps(click('Stop this task'), settle(), confirm('Stop this task'), settle(200))],
  ['tasks-empty', 'Tasks', 'empty project', 'billing/tasks', { scenario: 'empty-project' }],
  ['tasks-large', 'Tasks', '260 tasks', 'billing/tasks', { scenario: 'large' }],
  ['tasks-skeleton', 'Tasks', 'loading skeleton', 'billing/tasks', { latency: 4000, bootFast: true, wait: 700 }],

  ['ledger', 'Records', 'receipts', 'billing/ledger'],
  ['ledger-receipt', 'Records', 'receipt open', 'billing/ledger?task=TASK-010', {}, steps(opened('Receipt details'), settle())],
  ['ledger-verify', 'Records', 'chain verified', 'billing/ledger', {}, steps(click('Verify receipts'), settle(500))],
  ['ledger-broken', 'Records', 'chain broken', 'billing/ledger', {}, steps(mock(() => window.mock.store.tamper('billing')), click('Verify receipts'), settle(500))],
  ['ledger-events', 'Records', 'history, one open', 'billing/ledger/events', {}, steps((p) => p.locator('.audit details:has(.event) > summary').nth(1).click(), settle())],
  ['ledger-events-exact', 'Exact text', 'record of the history', 'billing/ledger/events', {}, steps((p) => p.locator('.audit details:has(.event) > summary').nth(1).click(), settle(), opened('Show exact record'), settle())],
  ['ledger-events-search', 'Records', 'history search', 'billing/ledger/events?q=receipt'],
  ['ledger-webhooks', 'Records', 'notifications, message list open', 'billing/ledger/webhooks', {}, steps(opened('Message list'), settle())],
  ['ledger-message-exact', 'Exact text', 'message, scrolled into view', 'billing/ledger/webhooks', {}, steps(opened('Message list'), settle(), opened('Show exact message'), settle(), figure)],
  ['ledger-message-copied', 'Exact text', 'message, copied and scrolled sideways', 'billing/ledger/webhooks', {}, steps(opened('Message list'), settle(), opened('Show exact message'), settle(), figure, (p) => p.locator('figure .box').evaluate((e) => { e.scrollLeft = 90; }), click('Copy the exact message'), settle(200))],
  ['ledger-message-failed', 'Exact text', 'message, cannot be read again', 'billing/ledger/webhooks', {}, steps(opened('Message list'), settle(), opened('Show exact message'), settle(), figure, mock(() => { window.mock.controls.offline = true; }), settle(500), middle('.pane [role=alert]'))],
  ['ledger-receipt-failed', 'Exact text', 'receipt, cannot be read again', 'billing/ledger?task=TASK-010', {}, steps(opened('Receipt details'), settle(), opened('Show exact record'), settle(), figure, mock(() => { window.mock.controls.offline = true; }), settle(500), middle('.pane [role=alert]'))],
  ['ledger-receipt-exact', 'Exact text', 'receipt, folded', 'billing/ledger?task=TASK-010', {}, steps(opened('Receipt details'), settle(), opened('Show exact record'), settle(), figure)],
  ['ledger-receipt-exact-open', 'Exact text', 'receipt, all lines', 'billing/ledger?task=TASK-010', {}, steps(opened('Receipt details'), settle(), opened('Show exact record'), settle(), click('Show all'), settle(200), figure)],
  ['ledger-webhook-off', 'Records', 'turn off dialog', 'billing/ledger/webhooks', {}, click('Turn off')],
  ['ledger-empty', 'Records', 'empty project', 'billing/ledger', { scenario: 'empty-project' }],
  ['ledger-skeleton', 'Records', 'loading skeleton', 'billing/ledger', { latency: 4000, bootFast: true, wait: 700 }],

  ['pulse', 'Overview', 'normal', 'billing/pulse'],
  ['pulse-clear', 'Overview', 'nothing waiting', 'emergency/pulse'],
  ['pulse-health', 'Overview', 'system health', 'billing/pulse', {}, click('System:')],
  ['pulse-export', 'Overview', 'export report', 'billing/pulse', {}, steps(click('Export report'), settle())],
  ['pulse-export-exact', 'Exact text', 'report, folded', 'billing/pulse', {}, steps(click('Export report'), settle(), opened('Show exact text'), settle(), figure)],
  ['pulse-export-exact-open', 'Exact text', 'report, all lines', 'billing/pulse', {}, steps(click('Export report'), settle(), opened('Show exact text'), settle(), click('Show all'), settle(200), figure)],
  ['pulse-export-failed', 'Overview', 'export report, cannot be read again', 'billing/pulse', {}, steps(click('Export report'), settle(), mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.emit(window.mock.store.project('billing'), 'task.artifact_changed', 'TASK-003', {}); }), settle(500))],
  ['pulse-export-offline', 'Overview', 'export report, connection dropped', 'billing/pulse', {}, steps(click('Export report'), settle(), mock(() => { window.mock.controls.offline = true; }), settle(500))],
  ['pulse-skeleton', 'Overview', 'loading skeleton', 'billing/pulse', { latency: 4000, bootFast: true, wait: 700 }],

  ['no-projects', 'No projects', 'empty database', '', { scenario: 'empty-db' }],
  ['failed-start', 'Start', 'server failing', '', { scenario: 'failing' }],
  ['unknown-project', 'Start', 'unknown project in the address', 'nowhere/tasks'],
  ['dev-panel', 'Mock controls', 'open', 'billing/attention', { dev: true }],
];
const MAIN = ['signin', 'guide-1', 'help', 'attention', 'detail-no-file', 'detail-failed', 'review-choose', 'review-answer', 'specs', 'tasks-selected', 'tasks-detail', 'ledger', 'ledger-webhooks', 'pulse'];
const EXACT = ['ledger-message-exact', 'ledger-message-copied', 'ledger-receipt-exact-open', 'pulse-export-exact', 'no-projects', 'detail-asked', 'ledger-events'];
const FILE = ['file-json', 'file-code', 'file-code-content', 'file-long', 'file-markdown', 'file-web', 'file-binary', 'file-mismatch', 'file-mismatch-top', 'file-mismatch-dialog'];
const STATES = ['topbar-healthy', 'connection-updating', 'connection-reconnecting', 'connection-offline', 'connection-stale', 'connection-in-dialog', 'connection-tasks'];
const MARKS = ['marks-top', 'marks-content', 'marks-approve', 'marks-approve-end', 'marks-dock-end', 'marks-changed', 'marks-many', 'marks-record', 'many-lines', 'many-lines-wrong', 'many-lines-approve'];
const EXTRA = [
  [[360, 740], [...MAIN, ...EXACT, ...STATES, 'review-repin', 'word', 'word-number']],
  [[360, 740, 'text200'], [...EXACT, ...FILE, ...STATES]],
  [[412, 915], MAIN],
  [[768, 1024], MAIN],
  [[1280, 800], MAIN],
  [[844, 390], MAIN],
  [[390, 844, 'text200'], MAIN],
  [[844, 390, 'text200'], ['attention', 'detail-no-file', 'review-choose']],
  [[820, 1180, 'text200'], ['attention', 'pulse']],
  [[1440, 900, 'text200'], ['attention', 'pulse', 'connection-reconnecting']],
];

/** States that the real server forces and the mockup does not have, so there is nothing to compare. */
export const NEW = new Set([
  'review-copy-broke', 'review-file-changed', 'pending-changed', 'pending-broken', 'pending-unread', 'pending-overtaken',
  'ledger-message-failed', 'ledger-receipt-failed', 'pulse-export-failed', 'pulse-export-offline',
  'offline-copy-last', 'offline-copy-slow', 'update-ready', 'update-explained', 'update-loading',
  'marks-top', 'marks-content', 'marks-all', 'marks-all-end', 'marks-failed', 'marks-word', 'marks-approve', 'marks-approve-end', 'marks-dock-end',
  'marks-changed', 'marks-many', 'many-lines', 'many-lines-go', 'many-lines-wrong', 'many-parts', 'many-lines-approve', 'marks-record',
]);
/** [shot, size], each picture once. */
export const JOBS = [
  ...WIDTHS.flatMap((size) => SHOTS.map((shot) => [shot, size])),
  ...EXTRA.flatMap(([size, names]) => SHOTS.filter((s) => names.includes(s[0])).map((shot) => [shot, size])),
  // Only here: they stand beside the states and the files of the mockup's own list.
  ...EXTRA.filter(([, names]) => names.includes('connection-stale')).flatMap(([size]) => SHOTS.filter((s) => s[0] === 'update-ready').map((shot) => [shot, size])),
  ...EXTRA.filter(([, names]) => names.includes('file-json')).flatMap(([size]) => SHOTS.filter((s) => MARKS.includes(s[0])).map((shot) => [shot, size])),
];
export const pictureName = ([name], [width, height, mode]) => `${name}-${width}${height < 500 ? '-landscape' : ''}${mode ? `-${mode}` : ''}`;

/** Where every picture is taken. The page writes times and numbers the way of the browser, so the machine
 *  must not decide it. The texts in tests/visual/deviations.ts are of this place too. */
export const PLACE = { timezoneId: 'Asia/Jakarta', locale: 'en-US' };
const NOW = new Date('2026-12-24T10:00:00Z');
const STEP_MS = 25;
/** Moves the clock of the page. Between two steps the page gets real time for what has no timer:
 *  answers, the saved copy, the fingerprint. So a busy machine cannot change what a picture shows. */
async function advance(page, ms) {
  for (let left = ms; left > 0; left -= STEP_MS) {
    await page.clock.runFor(Math.min(STEP_MS, left));
    await quiet(page);
  }
}
/** Two turns of the event loop in a row in which nothing on the page changed. */
const quiet = (page) => page.evaluate(async () => {
  let changed = true;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let calm = 0; calm < 2; calm = changed ? 0 : calm + 1) {
    changed = false;
    await new Promise((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = done; port2.postMessage(0); });
  }
  watch.disconnect();
});

/** Draws the page from nothing. A layer keeps the pixel it was rounded to when it was first drawn, and
 *  that may have been halfway to its place: the same page then has a line of text one pixel higher or
 *  lower. After one picture with nothing in it, every layer is drawn where it is now. The element with
 *  the focus is cut away and not hidden, because hiding it takes the focus. */
export async function redraw(page) {
  const nothing = await page.addStyleTag({ content: '*{visibility:hidden!important} :focus{visibility:visible!important;clip-path:inset(100%)!important}' });
  await page.screenshot();
  await nothing.evaluate((style) => style.remove());
}
/** Opens a page in the state of the shot. The caller takes the picture and closes the context.
 *  `how.still` is for comparing: no motion, and time in the page passes only when a step waits. */
export async function openShot(browser, origin, [, , , hash, options = {}, action], [width, height, mode], onError, how = {}) {
  const context = await browser.newContext({ ...PLACE, bypassCSP: true, ...(how.still ? { reducedMotion: 'reduce' } : {}), viewport: { width, height }, ...(width < 1024 ? { isMobile: true, hasTouch: true } : {}) });
  try {
    if (options.token !== false) await context.addInitScript(() => sessionStorage.getItem('deliver.token') ?? sessionStorage.setItem('deliver.token', 'demo-token'));
    if (!options.guide) await context.addInitScript(() => localStorage.setItem('deliver.guide', 'seen'));
    if (mode === 'text200') await context.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
    // One moment for every picture, so that two sets differ only where the page differs.
    if (how.still) {
      // A page that is shorter for a moment cuts its scroll position, but only if the browser lays it out
      // in that moment. Here it does so after every change, and not when a frame happens to come.
      await context.addInitScript(() => new MutationObserver(() => void document.documentElement.offsetHeight)
        .observe(document, { subtree: true, childList: true, attributes: true, characterData: true }));
      await context.clock.install({ time: new Date(NOW.getTime() - 60_000) });
      await context.clock.pauseAt(NOW);
    }
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    if (how.still) page.waitForTimeout = (ms) => advance(page, ms);
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => onError(e.message));
    const query = new URLSearchParams({ latency: '0' });
    if (options.scenario) query.set('scenario', options.scenario);
    if (options.auth === false) query.set('auth', '0');
    if (options.offline) query.set('offline', '1');
    if (options.dev) query.set('dev', '1');
    if (options.bootFast) {
      // Start on another project, then slow the server down and open the page to photograph.
      await page.goto(`${origin}/?${query}#/emergency/pulse`);
      await page.waitForTimeout(400);
      await page.evaluate(({ latency, to }) => { window.mock.controls.latency = latency; location.hash = `#/${to}`; }, { latency: options.latency, to: hash });
      await page.waitForTimeout(options.wait);
    } else {
      await page.goto(`${origin}/?${query}${hash ? `#/${hash}` : ''}`);
      await page.waitForTimeout(450);
    }
    if (action) {
      await action(page);
      await page.waitForTimeout(320);
    }
    if (how.still) await redraw(page);
    return page;
  } catch (e) {
    await context.close();
    throw e;
  }
}
