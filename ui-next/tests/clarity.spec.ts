import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { handIn } from './handin.ts';
import { FAST, live, signedIn } from './helpers.ts';

/** Round 3: no word that names an audience or a department, no unexplained code, no raw text that
 *  nobody asked for. The scans walk every screen, dialog and state below. */
const FORBIDDEN = /\b(non-?engineers?|engineers?|engineering|developers?|devs?|finance|product (owner|manager)s?|non-?technical|technical|stakeholders?|ops|devops|legal|auditors?|accountants?|marketing|departments?)\b/i;
/** TASK-002 and its family. */
const NUMBER = /\b(TASK|SPEC|REQ|AC|ATT|ATN|GRT|REF|WH)-\d{3,}\b/;

type Step = (page: Page) => Promise<unknown>;
const click = (name: string | RegExp): Step => (page) => page.getByRole('button', { name }).first().click();
const inDialog = (name: string): Step => (page) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
const pick = (name: string): Step => (page) => page.getByRole('radio', { name }).check();
const primary: Step = (page) => page.locator('.ticket footer button.primary').first().click();
const ready = [7, 8].map((n): Step => (page) => page.getByLabel(new RegExp(`^Select .*TASK-00${n}$`)).check());
const mock = (act: () => void): Step => (page) => page.evaluate(act);
/** Cuts the line once, with a slow server, so the states on the way back can be seen. */
const slowDrop = mock(() => { window.mock.controls.latency = 4000; window.mock.controls.drop(); });
const wait: Step = (page) => page.waitForTimeout(260);
/** Starts the page once more, without a connection. The server wants no token, so lists are saved. */
const coldStart = (open: string, again: string): Step => async (page) => {
  await page.evaluate(() => localStorage.setItem('deliver.guide', 'seen'));
  await page.goto(`/?${FAST}&auth=0${open}`);
  await page.waitForTimeout(500);
  await page.evaluate((to) => { window.mock.controls.offline = true; history.replaceState(null, '', to); }, `/${again}`);
  await page.reload();
};

/** The same, but with a server that takes the request and does not answer. */
const slowStart: Step = async (page) => {
  await coldStart('#/billing/attention', '#/billing/attention')(page);
  await page.evaluate(() => { window.mock.controls.offline = false; history.replaceState(null, '', '/?auth=0&latency=90000#/billing/attention'); });
  await page.reload();
};

/** [screen, address, options, steps] */
const SCREENS: [string, string, { query?: string; signedOut?: boolean }, ...Step[]][] = [
  ['sign-in', '', { signedOut: true }],
  ['sign-in refused', '', { signedOut: true }, (p) => p.locator('#token').fill('expired'), click('Sign in')],
  ['guide 1', 'billing/attention', {}, click('Help'), click('Take the short tour')],
  ['guide 2', 'billing/attention', {}, click('Help'), click('Take the short tour'), click('Next')],
  ['guide 3', 'billing/attention', {}, click('Help'), click('Take the short tour'), click('Next'), click('Next')],
  ['guide 4', 'billing/attention', {}, click('Help'), click('Take the short tour'), click('Next'), click('Next'), click('Next')],
  ['help', 'billing/attention', {}, click('Help')],
  ['projects', 'billing/attention', {}, click(/^Switch project/)],
  ['connection', 'billing/attention', {}, click('Help'), click('Connection and sign-out')],
  ['updating', 'billing/attention', {}, slowDrop, (p) => p.waitForTimeout(2300)],
  ['reconnecting', 'billing/attention/ATN-003', {}, slowDrop, wait, click(/^Reconnecting/)],
  ['offline', 'billing/attention', {}, mock(() => { window.mock.controls.offline = true; }), wait, (p) => p.waitForTimeout(1200), click(/^Offline/)],
  ['offline start, saved list', '', { signedOut: true }, coldStart('#/billing/attention', '#/billing/attention')],
  ['offline start, no project named', '', { signedOut: true }, coldStart('#/billing/attention', '')],
  ['slow start, saved list', '', { signedOut: true }, slowStart, (p) => p.waitForTimeout(3300)],
  ['offline start, nothing saved', '', { signedOut: true }, coldStart('#/billing/attention', '#/editorial/attention')],
  ['new version', 'billing/attention', {}, mock(() => { window.mock.updates.ready = true; }), wait, click('What is a new version of Deliver?')],
  ['offline, deciding', 'billing/attention/ATN-003', {}, primary, mock(() => { window.mock.controls.offline = true; }), (p) => p.waitForTimeout(1600)],
  ['out of date', 'billing/attention', {}, mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.decideElsewhere('billing'); }), wait, click(/^Out of date/)],
  ['file, does not match', 'billing/attention/ATN-007', {}, primary],
  ['files, none match', 'billing/attention/ATN-003', { query: `${FAST}&scenario=mismatch` }],
  ['file, looks different', 'billing/attention/ATN-003', {}, (p) => handIn(p), wait, click('See all lines'), wait],
  ['file, looks different, name and record', 'billing/ledger/events', {}, (p) => handIn(p, 'one\n', 'p\u0430yee.txt', 'All \u202egood\u200b.'), wait, (p) => p.locator('details:has(.event) > summary').first().click(), (p) => p.getByText('Show exact record').first().click()],
  ['approve, looks different', 'billing/attention/ATN-003', {}, (p) => handIn(p), wait, primary, click('Continue')],
  ['whole file, not read', 'billing/attention/ATN-003', {}, (p) => handIn(p), wait, mock(() => { window.mock.controls.failNext = true; }), click('See all lines'), wait],
  ['review', 'billing/attention', {}],
  ['review, search', 'billing/attention?q=zebra', {}, click('Search')],
  ['review, decided', 'billing/attention?status=RESOLVED', {}],
  ['review, empty', 'emergency/attention', {}],
  ['review, refresh failed', 'billing/attention', {}, mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.decideElsewhere('billing'); }), wait],
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): [string, string, object] => [`review item ${n}`, `billing/attention/ATN-00${n}`, {}]),
  ['choose', 'billing/attention/ATN-002', {}, primary],
  ['approve', 'billing/attention/ATN-003', {}, primary, click('Continue')],
  ['approve anyway', 'billing/attention/ATN-002', {}, primary, pick('Approve anyway'), click('Continue'), wait, inDialog('Approve anyway')],
  ['reject', 'billing/attention/ATN-003', {}, primary, pick('Reject the work'), click('Continue')],
  ['update spec', 'billing/attention/ATN-001', {}, primary],
  ['decided message', 'billing/attention/ATN-003', {}, primary, click('Continue'), wait, inDialog('Approve and finish')],
  ['lost request', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'lost-request'; }), primary, click('Continue'), wait, inDialog('Approve and finish')],
  ['lost request, file changed', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'lost-request'; }), primary, click('Continue'), wait, inDialog('Approve and finish'), wait, mock(() => { window.mock.controls.movingFile = true; window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); })],
  ['lost request, copy broken', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'lost-request'; }), primary, click('Continue'), wait, inDialog('Approve and finish'), wait, mock(() => window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999')), click('Send again')],
  ['lost request, review not read', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'lost-request'; }), primary, click('Continue'), wait, inDialog('Approve and finish'), wait, mock(() => { window.mock.controls.setScenario('failing'); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); })],
  ['lost request, decided elsewhere', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'lost-request'; }), primary, click('Continue'), wait, inDialog('Approve and finish'), wait, mock(() => { window.mock.store.decideElsewhere('billing', 'ATN-003'); })],
  ['approving, copy breaks', 'billing/attention/ATN-003', {}, primary, click('Continue'), wait, mock(() => { window.mock.store.spoilFile('billing', 'TASK-003', 'ORDER-100001', 'ORDER-999999'); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), wait],
  ['approving, file changes', 'billing/attention/ATN-003', {}, primary, click('Continue'), wait, mock(() => { const p = window.mock.store.project('billing'); const t = p.tasks.find((x) => x.task_key === 'TASK-003'); if (t) t.artifact_hash = 'f'.repeat(64); window.mock.store.emit(window.mock.store.project('billing'), 'attention.updated', 'ATN-003', { task_key: 'TASK-003' }); }), wait],
  ['conflict', 'billing/attention/ATN-003', {}, mock(() => { window.mock.controls.writeFault = 'conflict'; }), primary, click('Continue'), wait, inDialog('Approve and finish')],
  ['decided elsewhere', 'billing/attention/ATN-003', {}, primary, mock(() => { window.mock.store.decideElsewhere('billing', 'ATN-003'); })],
  ['specs', 'billing/specs', {}],
  ['specs, second', 'billing/specs/SPEC-002', {}],
  ['spec approve', 'billing/specs', {}, click('Approve this version')],
  ['spec approved', 'billing/specs', {}, click('Approve this version'), wait, inDialog('Approve this version')],
  ['specs, other project', 'editorial/specs', {}],
  ['specs, third project', 'emergency/specs', {}],
  ['specs, empty', 'billing/specs', { query: `${FAST}&scenario=empty-project` }],
  ['references', 'billing/specs/references', {}],
  ['references, empty', 'billing/specs/references', { query: `${FAST}&scenario=empty-project` }],
  ...[1, 2].map((n): [string, string, object] => [`reference ${n}`, `billing/specs/references/REF-00${n}`, {}]),
  ['reference, other project', 'editorial/specs/references/REF-001', {}],
  ['reference, third project', 'emergency/specs/references/REF-001', {}],
  ['tasks', 'billing/tasks', {}],
  ['tasks, search', 'billing/tasks?state=ACTIVE', {}, click('Search')],
  ['tasks, other project', 'editorial/tasks', {}],
  ['tasks, third project', 'emergency/tasks', {}],
  ['tasks, empty', 'billing/tasks', { query: `${FAST}&scenario=empty-project` }],
  ['start', 'billing/tasks?state=READY', {}, ...ready, click('Start 2 tasks')],
  ['start report', 'billing/tasks?state=READY', {}, ...ready, click('Start 2 tasks'), wait, inDialog('Start 2 tasks')],
  ...[1, 6, 8, 10, 15, 18, 19, 20].map((n): [string, string, object] => [`task ${n}`, `billing/tasks/TASK-0${String(n).padStart(2, '0')}`, {}]),
  ['task, unknown', 'billing/tasks/TASK-999', {}],
  ['review item, unknown', 'billing/attention/ATN-999', {}],
  ['reference, unknown', 'billing/specs/references/REF-999', {}],
  ['stop', 'billing/tasks/TASK-009', {}, click('Stop this task'), wait, inDialog('Stop this task')],
  ['receipts', 'billing/ledger', {}],
  ['receipts, empty', 'billing/ledger', { query: `${FAST}&scenario=empty-project` }],
  ['verify', 'billing/ledger', {}, click('Verify receipts')],
  ['verify, broken', 'billing/ledger', {}, mock(() => window.mock.store.tamper('billing')), click('Verify receipts')],
  ['history', 'billing/ledger/events', {}, (p) => p.getByRole('button', { name: /^Show \d+ more/ }).click()],
  ['history, search', 'billing/ledger/events?q=zebra', {}],
  ['history, other project', 'editorial/ledger/events', {}],
  ['history, third project', 'emergency/ledger/events', {}],
  ['notifications', 'billing/ledger/webhooks', {}],
  ['notifications, off', 'emergency/ledger/webhooks', {}],
  ['notifications, none', 'billing/ledger/webhooks', { query: `${FAST}&scenario=empty-project` }],
  ['exact message, not read', 'billing/ledger/webhooks', {}, (p) => p.locator('summary', { hasText: 'Message list' }).click(), mock(() => window.mock.controls.setScenario('failing')), (p) => p.getByText('Show exact message').first().click()],
  ['turn off', 'billing/ledger/webhooks', {}, click('Turn off')],
  ['send again', 'billing/ledger/webhooks', {}, click('Send failed again')],
  ['overview', 'billing/pulse', {}],
  ['overview, clear', 'emergency/pulse', {}],
  ['health', 'billing/pulse', {}, click(/^System/)],
  ['export', 'billing/pulse', {}, click('Export report')],
  ['export, connection dropped', 'billing/pulse', {}, click('Export report'), mock(() => { window.mock.controls.offline = true; }), wait],
  ['no projects', '', { query: `${FAST}&scenario=empty-db` }],
  ['start failed', '', { query: `${FAST}&scenario=failing` }],
  ['unknown project', 'nowhere/tasks', {}],
];

/** Every closed section opened, except the exact text: that is a separate question. */
async function openSections(page: Page): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    const more = await page.evaluate(() => {
      const closed = [...document.querySelectorAll<HTMLDetailsElement>('details:not([open])')].filter((d) => !d.querySelector('summary')?.textContent?.includes('Show exact'));
      closed.forEach((d) => { d.open = true; });
      return closed.length;
    });
    if (!more) return;
    await page.waitForTimeout(60);
  }
}
/** Words a person can see, hear or hover, and what is wrong with the codes and buttons. */
const inspect = (page: Page) => page.evaluate((source) => {
  const number = new RegExp(source);
  const words: string[] = [document.title];
  const loose: string[] = [];
  const braces: string[] = [];
  const buttons: string[] = [];
  const own = (e: Element): boolean => !e.closest('[aria-label="Mock controls"]');
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.textContent?.trim() ?? '';
    const parent = walk.currentNode.parentElement;
    if (!text || !parent || !own(parent) || parent.closest('script, style')) continue;
    words.push(text);
    if (parent.closest('figure')) continue;
    // A number has its label in the same element. The glossary explains the numbers themselves.
    if (number.test(text) && !parent.closest('[data-key], [data-term], [popover]') && !/number [A-Z]+-\d/.test(text)) loose.push(text);
    if (/[a-f0-9]{16,}|\b01K[A-Z0-9]{8,}|:\/\//.test(text) && !parent.closest('[data-key]')) loose.push(text);
    if (/[{}]|"\s*:/.test(text)) braces.push(text);
  }
  for (const e of document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
    if (own(e)) words.push(...['aria-label', 'title', 'placeholder', 'alt'].map((a) => e.getAttribute(a) ?? ''));
  }
  for (const b of document.querySelectorAll<HTMLElement>('button, a[href], [role=button]')) {
    if (own(b) && !b.textContent?.trim() && (!b.getAttribute('aria-label') || !b.title)) buttons.push(b.outerHTML.slice(0, 120));
  }
  return { text: words.join('\n'), loose, braces, buttons };
}, NUMBER.source);

const GROUPS = 6;
for (let group = 0; group < GROUPS; group += 1) {
  test(`every screen: no audience words, no loose codes, no raw text, no unnamed buttons (${group + 1}/${GROUPS})`, async ({ browser, baseURL }) => {
    test.setTimeout(60_000);
    for (const [name, hash, options, ...steps] of SCREENS.filter((_, i) => i % GROUPS === group)) {
      const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      if (options.signedOut) await page.goto(`/?${FAST}`);
      else await signedIn(page, hash, options.query);
      await page.waitForTimeout(350);
      for (const step of steps) await step(page);
      await page.waitForTimeout(300);
      await openSections(page);
      const found = await inspect(page);
      expect.soft(found.text.length, `${name}: the screen has text`).toBeGreaterThan(60);
      expect.soft(FORBIDDEN.exec(found.text)?.[0], `${name}: audience or department word`).toBeUndefined();
      expect.soft(found.loose, `${name}: codes without a label`).toEqual([]);
      expect.soft(found.braces, `${name}: raw text`).toEqual([]);
      expect.soft(found.buttons, `${name}: icon buttons without name and tooltip`).toEqual([]);
      await context.close();
    }
  });
}

test('the demo data and the exported report have no audience words', async ({ page }) => {
  for (const scenario of ['normal', 'large']) {
    await signedIn(page, 'billing/pulse', `${FAST}&scenario=${scenario}`);
    await live(page);
    const texts = await page.evaluate(() => window.mock.store.projects.map((p) => ({ data: JSON.stringify(p), report: window.mock.store.exportMarkdown(p.slug) })));
    expect(texts).toHaveLength(3);
    for (const { data, report } of texts) {
      expect.soft(FORBIDDEN.exec(data)?.[0]).toBeUndefined();
      expect.soft(FORBIDDEN.exec(report)?.[0]).toBeUndefined();
      // No SHOUTING_CODES in a file that people read.
      expect(/\b[A-Z]{4,}(_[A-Z]+)*\b(?!-\d)/.exec(report)?.[0]).toBeUndefined();
    }
  }
});

const viewer = (page: Page) => page.locator('figure');
async function openMessage(page: Page): Promise<void> {
  await signedIn(page, 'billing/ledger/webhooks');
  await live(page);
  await page.locator('summary', { hasText: 'Message list' }).click();
  await page.getByText('Show exact message').first().click();
  await expect(viewer(page)).toBeVisible();
}

test('the exact message opens on request and copies whole', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signedIn(page, 'billing/ledger/webhooks');
  await live(page);
  await page.locator('summary', { hasText: 'Message list' }).click();
  await expect(viewer(page)).toHaveCount(0);
  await page.getByText('Show exact message').first().click();
  await expect(viewer(page).locator('figcaption')).toContainText('The exact message that will be sent to the receiver');
  await viewer(page).getByRole('button', { name: 'Copy the exact message' }).click();
  await expect(viewer(page).getByRole('button', { name: 'Copied the exact message' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const sent = await page.evaluate(() => window.mock.store.project('billing').events);
  expect(sent).toContainEqual(JSON.parse(copied));
  await page.getByText('Hide exact message').click();
  await expect(viewer(page)).toHaveCount(0);
});

test('a long text is folded, and copying it takes the folded part too', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signedIn(page, 'billing/pulse');
  await live(page);
  await page.getByRole('button', { name: 'Export report' }).click();
  await page.getByText('Show exact text').click();
  await expect(viewer(page).locator('.line')).toHaveCount(12);
  const more = viewer(page).getByRole('button', { name: /^Show all \d+ lines$/ });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await viewer(page).getByRole('button', { name: 'Copy the exact text' }).click();
  await expect(viewer(page).getByRole('button', { name: 'Copied the exact text' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(await page.evaluate(() => window.mock.store.exportMarkdown('billing')));
  await more.click();
  await expect(viewer(page).getByRole('button', { name: 'Show fewer lines' })).toHaveAttribute('aria-expanded', 'true');
  expect((await viewer(page).locator('pre').textContent())?.trimEnd()).toBe(copied.trimEnd());
});

for (const [name, width, scale] of [['360 px', 360, '100%'], ['390 px with 200% text', 390, '200%'], ['1440 px', 1440, '100%']] as const) {
  test(`the viewer never wraps a line and never widens the page: ${name}`, async ({ page }) => {
    await page.addInitScript((size) => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = size; }), scale);
    await page.setViewportSize({ width, height: 844 });
    await openMessage(page);
    await page.waitForTimeout(100);
    const seen = await viewer(page).evaluate((figure) => {
      const box = figure.querySelector<HTMLElement>('.box');
      const lines = [...figure.querySelectorAll<HTMLElement>('.line')].map((l) => l.getBoundingClientRect().height);
      const pane = figure.closest('.pane');
      return { wraps: Math.max(...lines) - Math.min(...lines) > 1, scrolls: box ? box.scrollWidth > box.clientWidth : false, stop: box?.tabIndex, page: pane ? pane.scrollWidth > pane.clientWidth + 1 : true };
    });
    expect(seen.wraps).toBe(false);
    expect(seen.page).toBe(false);
    if (width < 1440) {
      expect([seen.scrolls, seen.stop]).toEqual([true, 0]);
      const box = viewer(page).locator('.box');
      await box.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
    }
  });
}

test('every colour in the viewer has at least 4.5:1 contrast', async ({ page }) => {
  await openMessage(page);
  const ratios = await viewer(page).evaluate((figure) => {
    const light = (colour: string): number => {
      const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => { const c = Number(v) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const back = light(getComputedStyle(figure).backgroundColor);
    const sample = (name: string): number => {
      const span = document.createElement('span');
      span.style.color = `var(${name})`;
      figure.append(span);
      const front = light(getComputedStyle(span).color);
      span.remove();
      return (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
    };
    return ['--code-key', '--code-string', '--code-number', '--code-word', '--code-mark', '--quiet', '--ink'].map((n) => [n, sample(n)] as const);
  });
  for (const [name, ratio] of ratios) expect(ratio, name).toBeGreaterThanOrEqual(4.5);
});

test('a fingerprint is short, explained, and copies whole', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signedIn(page, 'billing/attention/ATN-003');
  await live(page);
  await expect(page.getByText('The submitted file', { exact: true })).toBeVisible();
  const fact = page.locator('dl > div').filter({ hasText: 'Fingerprint of the file' }).first();
  await expect(fact.locator('.hash')).toHaveText(/^[0-9a-f]{6} … [0-9a-f]{6}$/);
  await expect(fact.getByRole('button', { name: 'What is a fingerprint?' })).toBeVisible();
  await fact.getByRole('button', { name: 'Copy fingerprint of the file' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[0-9a-f]{64}$/);
});

test('copying works without the clipboard API, also inside a dialog', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await signedIn(page, 'billing/specs/references/REF-001');
  await live(page);
  const copy = page.getByRole('dialog').getByRole('button', { name: /^Cop(y|ied) fingerprint of the document$/ });
  await copy.click();
  await expect(copy).toContainText('Copied');
  await expect(copy).toBeFocused();
});

test('every list with check bars has a legend that explains the colours', async ({ page }) => {
  for (const hash of ['billing/attention', 'billing/tasks', 'billing/pulse']) {
    await signedIn(page, hash);
    await live(page);
    const legend = page.locator('main > div:not([inert]) .legend');
    for (const word of ['Passed', 'Waiting', 'Problem', 'Not needed']) await expect(legend).toContainText(word);
    await legend.getByRole('button', { name: 'What do the small coloured bars mean?' }).click();
    await expect(page.getByRole('group', { name: 'What do the small coloured bars mean?' })).toContainText('rules, test, score, sign-off');
  }
});

test('numbers in the menu say what they count', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signedIn(page, 'billing/attention');
  await live(page);
  const menu = page.getByRole('navigation', { name: 'Workspace' });
  await expect(menu.locator('.badge')).toHaveText(['8 waiting', '1 draft', '2 ready', '3 receipts']);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu.getByRole('link', { name: /Review/ })).toHaveAttribute('title', 'Review: 8 waiting');
  await page.getByRole('button', { name: 'Help' }).click();
  await expect(page.getByRole('dialog').getByRole('region', { name: 'Numbers in the menu' })).toContainText('items that wait for your decision');
});
