import type { Page } from '@playwright/test';
import type { NovaLit } from './novalit.mjs';
import { expect, test } from './fixtures.ts';

/** The page of the beacons, with real listeners that run their own commands. */
const beacon = (page: Page, name: string) => page.locator('.beacons > li').filter({ has: page.getByRole('heading', { name, exact: true }) });
async function open(page: Page, site: string, { token }: NovaLit, slug: string): Promise<void> {
  await page.addInitScript((t) => sessionStorage.setItem('novalit.token', t), token);
  await page.goto(`${site}#/${slug}/beacons`);
  await expect(page.locator('.app')).toHaveAttribute('data-connection', 'healthy');
}
const cancel = ({ call }: NovaLit, slug: string, key: string) => call('POST', `/projects/${slug}/tasks/${key}/cancel`, { reason: 'Late.', confirm: true });
const ask = ({ call }: NovaLit, slug: string, key: string) => call('POST', `/projects/${slug}/tasks/${key}/ask`, { question: 'Which name?' });

test('AC-120 shows the listeners of this project only, and one that does not run can be put out', async ({ page, novalit, site, slug }) => {
  await novalit.call('POST', '/projects', { slug: `${slug}-b`, name: 'Another' });
  const other = await novalit.listen(`${slug}-b`, 'elsewhere', ['task.asked']);
  const phone = await novalit.listen(slug, 'phone', ['task.asked', 'spec.approved']);
  await novalit.lose(slug, 'chat', ['task.canceled', 'task.asked'], () => cancel(novalit, slug, 'TASK-003'));
  await ask(novalit, slug, 'TASK-004');
  await open(page, site, novalit, slug);
  await expect(page.locator('.beacons > li')).toHaveCount(2);
  await expect(page.locator('main')).not.toContainText('elsewhere');
  await expect(beacon(page, 'phone')).toContainText(/Awake.*A probe asks you something, or a star is born.*A probe asks: Send the file.*0 pulses.*Nothing waits/s);
  await expect(beacon(page, 'phone').getByRole('button')).toHaveCount(0);
  await expect(beacon(page, 'chat')).toContainText(/Asleep since.*1 pulse lost.*task\.canceled: Name the file.*1 pulse.*Until it wakes.*Lost in the dark.*task\.canceled: Name the file.*It called 5 times\. The last time: exit code 1\./s);
  // No page shows what a listener runs.
  expect(await page.content()).not.toContain('jsonl');
  // It is told by nobody: no event says that a listener stopped.
  await phone.stop();
  await expect(beacon(page, 'phone')).toContainText('Asleep since', { timeout: 10_000 });
  await page.getByRole('button', { name: 'Put it out, chat' }).click();
  await expect(page.locator('.toast')).toHaveText('Its light is out.');
  await expect(page.locator('.beacons > li')).toHaveCount(1);
  await other.stop();
});
test('AC-127 let it call again: a listener that runs sends the lost pulse with its own command', async ({ page, novalit, site, slug }) => {
  const lost = await novalit.lose(slug, 'phone', ['task.canceled'], () => cancel(novalit, slug, 'TASK-003'));
  const phone = await novalit.listen(slug, 'phone', ['task.canceled']);
  await open(page, site, novalit, slug);
  await expect(beacon(page, 'phone')).toContainText(/Awake, 1 pulse lost/);
  // It has asked for work by now, and was given none.
  await page.waitForTimeout(1500);
  expect(phone.heard()).toEqual([]);
  await page.getByRole('button', { name: 'Let it call again, phone' }).click();
  await expect(page.locator('.toast')).toHaveText('It calls again.');
  await expect.poll(phone.heard, { timeout: 10_000 }).toEqual([lost]);
  await expect(beacon(page, 'phone')).toContainText(/Awake.*0 pulses.*Nothing waits/s, { timeout: 10_000 });
  await expect(beacon(page, 'phone')).not.toContainText('lost');
});
test('AC-127 let it call again: a listener that does not run sends it after its next start', async ({ page, novalit, site, slug }) => {
  const lost = await novalit.lose(slug, 'phone', ['task.canceled'], () => cancel(novalit, slug, 'TASK-003'));
  await open(page, site, novalit, slug);
  await page.getByRole('button', { name: 'Let it call again, phone' }).click();
  await expect(page.locator('.toast')).toHaveText('It calls again when it wakes.');
  await expect(beacon(page, 'phone')).toContainText(/Asleep since.*1 pulse.*Until it wakes/s);
  await expect(beacon(page, 'phone')).not.toContainText('lost');
  const phone = await novalit.listen(slug, 'phone', ['task.canceled']);
  await expect.poll(phone.heard, { timeout: 10_000 }).toEqual([lost]);
  await expect(beacon(page, 'phone')).toContainText(/Awake.*0 pulses.*Nothing waits/s, { timeout: 10_000 });
});
