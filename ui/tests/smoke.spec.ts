import { expect, test } from '@playwright/test';
import { FAST, PAGES, galaxy, heading, help, live, menu, set, signedIn, token } from './helpers.ts';

test('the first page is the sky, and each page has its title, its sentence and what to do while it is empty', async ({ page }) => {
  await signedIn(page, '');
  await live(page);
  await expect(page).toHaveURL(/#\/billing\/now$/);
  const words = [/When a plan is written, a nebula appears here/, /A star is a plan.*No stars yet/s, /nobody can change it.*Nothing has crossed it yet/s, /It does not know who hears it\..*It is quiet out here/s];
  for (const [i, [view, name, title]] of PAGES.entries()) {
    if (i > 0) await menu(page, name).click();
    await expect(page).toHaveURL(new RegExp(`#/billing/${view}$`));
    await expect(heading(page)).toHaveText(title);
    // Going somewhere puts the focus on the title. Opening the app takes it from nobody.
    if (i > 0) await expect(heading(page)).toBeFocused();
    await expect(page.locator('main')).toContainText(words[i]!);
    await expect(page).toHaveTitle(`${name}, NovaLit`);
    await expect(page.locator('nav [aria-current=page]')).toHaveText(name);
  }
  // The browser's own Back goes through them in the order they were visited.
  await page.goBack();
  await expect(heading(page)).toHaveText('Event horizon');
});

test('an address that is no page says so and leads back', async ({ page }) => {
  for (const hash of ['billing/attention', 'billing/plans/SPEC-001', 'billing/plan/nothing', 'billing/task']) {
    await signedIn(page, hash);
    await expect(heading(page)).toHaveText('Empty space');
    await page.getByRole('link', { name: 'Return to the sky' }).click();
    await expect(heading(page)).toHaveText('Before the first star');
  }
});

test('a project that is not there: the page says so, and another one can be opened', async ({ page }) => {
  await signedIn(page, 'nowhere/plans');
  await expect(heading(page)).toHaveText('No such galaxy');
  await expect(page.locator('main')).toContainText('called “nowhere”');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.getByRole('link', { name: 'Fly to Payments' }).click();
  await live(page);
  await page.evaluate(() => { location.hash = '#/nowhere/now'; });
  await galaxy(page).selectOption('Publishing');
  await expect(page).toHaveURL(/#\/editorial\/now$/);
  await live(page);
});

test('sign-in refuses a bad token, keeps a good one across a reload', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await expect(page.getByRole('alert')).toHaveText('The sky opens only with a key.');
  await page.getByLabel('Your key, the access token').fill('expired');
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await expect(page.getByRole('alert')).toContainText('This key does not fit.');
  await expect(page.getByLabel('Your key, the access token')).toBeFocused();
  expect(await token(page)).toBeNull();
  await page.getByLabel('Your key, the access token').fill('demo');
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await live(page);
  await page.reload();
  await live(page);
  await expect(heading(page)).toHaveText('Before the first star');
});

test('the practice build opens without typing, and explains a failure', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  const door = page.getByRole('button', { name: 'Look at a made-up sky' });
  // The first request has to be answered, or going offline replaces the sign-in page.
  await expect(door).toBeVisible();
  await set(page, { offline: true });
  await door.click();
  await expect(page.getByRole('alert')).toContainText('You are out of reach.');
  await set(page, { offline: false });
  await door.click();
  await live(page);
  expect(await token(page)).toBe('demo');
});

test('a 401 clears the token and asks to sign in, then returns to the same page', async ({ page }) => {
  await signedIn(page, 'billing/records');
  await live(page);
  await set(page, { next401: true });
  await page.evaluate(() => window.mock.store.rename('billing', 'Money'));
  await expect(page.getByText('Your session ended')).toBeVisible();
  expect(await token(page)).toBeNull();
  await expect(galaxy(page)).toHaveCount(0);
  await page.getByLabel('Your key, the access token').fill('again');
  await page.getByRole('button', { name: 'Open the sky' }).click();
  await expect(heading(page)).toHaveText('Event horizon');
});

test('signing out is in the help, clears the token and shows nothing of the project', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await help(page).click();
  await page.getByRole('button', { name: /sign out/ }).click();
  await expect(heading(page)).toHaveText('The sky closed');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Payments')).toHaveCount(0);
  expect(await token(page)).toBeNull();
});

test('switching project keeps the session, starts at its sky and follows its own events', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  await galaxy(page).selectOption('Publishing');
  await expect(page).toHaveURL(/#\/editorial\/now$/);
  await live(page);
  expect(await token(page)).toBe('demo');
  await page.evaluate(() => window.mock.store.rename('editorial', 'Books'));
  await expect(galaxy(page).locator('option:checked')).toHaveText('Books');
});

test('an empty database is not a sign-out', async ({ page }) => {
  await signedIn(page, '', `${FAST}&scenario=empty-db`);
  await expect(heading(page)).toHaveText('Before the first galaxy');
  await expect(page.getByLabel('Your key, the access token')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Look again' })).toBeEnabled();
  expect(await token(page)).toBe('demo');
});

test('a server with a problem at the start: the page says it, and Look again works', async ({ page }) => {
  await signedIn(page, 'billing/now', `${FAST}&scenario=failing`);
  await expect(page.getByRole('alert')).toContainText('The server had a problem. Nothing was changed.');
  await page.evaluate(() => window.mock.controls.setScenario('normal'));
  await page.getByRole('button', { name: 'Look again' }).click();
  await live(page);
});

test('the help opens with "?" and with its button, and gives the focus back', async ({ page }) => {
  await signedIn(page, 'billing/plans');
  await live(page);
  const dialog = page.getByRole('dialog', { name: '“Done” is a word. Proof is light.' });
  await help(page).click();
  // Six laws and four lights, and what the six words mean.
  await expect(dialog.getByRole('listitem')).toHaveCount(10);
  await expect(dialog.getByRole('term')).toHaveCount(6);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(help(page)).toBeFocused();
  await menu(page, 'Stars').focus();
  await page.keyboard.press('?');
  await dialog.getByRole('button', { name: 'Return to the sky' }).click();
  await expect(menu(page, 'Stars')).toBeFocused();
});
test('a press outside closes a window that has nothing written in it', async ({ page }) => {
  await signedIn(page, 'expenses/task/TASK-005');
  await live(page);
  const [dialog, drift] = [page.getByRole('dialog'), page.getByRole('button', { name: 'Let it drift' })];
  await drift.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
  await drift.click();
  await dialog.getByRole('textbox').fill('Half a thought');
  await page.mouse.click(4, 4);
  await page.waitForTimeout(400);
  await expect(dialog.getByRole('textbox')).toHaveValue('Half a thought');
});

test('"?" is only a character while somebody types', async ({ page }) => {
  await page.goto(`/?${FAST}`);
  await page.getByLabel('Your key, the access token').press('?');
  await expect(page.getByLabel('Your key, the access token')).toHaveValue('?');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('nothing is requested from another host', async ({ page, baseURL }) => {
  const foreign: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(`${baseURL}/`)) foreign.push(r.url()); });
  await signedIn(page, 'billing/beacons');
  await live(page);
  // The font is here, and it is ours.
  expect(await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].map((f) => `${f.family} ${f.status}`); })).toEqual(['Archivo loaded']);
  expect(foreign).toEqual([]);
});
