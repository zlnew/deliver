import { ApiError, allPages } from '../../src/lib/api.ts';
import type { NovaLitEvent } from '../../src/lib/types.ts';
import { expect, test, write } from './fixtures.ts';

/** Stops and starts the server, so these run one after the other on a server that nobody shares. */
test.describe.configure({ mode: 'serial' });

test('a server that stops: the stream ends, reads are offline, a write is unknown, and all goes on afterwards', async ({ novalit, api, slug }) => {
  const history = await allPages((o) => api.listEvents(slug, o), new AbortController().signal);
  const last = history.at(-1)!.event_id;
  let closed: ApiError | null = null;
  api.openEvents(slug, last, { onOpen: () => {}, onEvent: () => {}, onKeepalive: () => {}, onClose: (e) => void (closed = e) });
  await api.getProject(slug);
  await novalit.stop();
  await expect.poll(() => closed).toMatchObject({ code: 'NETWORK' });
  await expect(api.getProject(slug)).rejects.toMatchObject({ code: 'NETWORK' });
  const sent = write();
  const cancel = () => api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, sent);
  await expect(cancel()).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });

  await novalit.start();
  // The same key again: it counts once, whatever happened to the first try.
  await cancel();
  await cancel();
  const after: NovaLitEvent[] = [];
  const close = api.openEvents(slug, last, { onOpen: () => {}, onEvent: (e) => void after.push(e), onKeepalive: () => {}, onClose: () => {} });
  await expect.poll(() => after.map((e) => e.type)).toEqual(['task.canceled']);
  close();
});

test('the app stays open while the server is away, says so, and is up to date again afterwards', async ({ page, novalit, site, slug }) => {
  const app = page.locator('.app');
  await page.addInitScript((token) => sessionStorage.setItem('novalit.token', token), novalit.token);
  await page.goto(`${site}#/${slug}/plans`);
  await expect(app).toHaveAttribute('data-connection', 'healthy');
  await novalit.stop();
  await expect(page.getByRole('region', { name: 'Connection' })).toContainText('You are out of reach. What you see is old light.');
  await expect(page.locator('main h1')).toHaveText('Stars');
  await novalit.start();
  await page.getByRole('button', { name: 'Reach out again' }).click();
  await expect(app).toHaveAttribute('data-connection', 'healthy');
  await expect(page.getByRole('region', { name: 'Connection' })).toHaveCount(0);
});
