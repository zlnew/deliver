import { ApiError, allPages } from '../../src/lib/api.ts';
import type { DeliverEvent } from '../../src/lib/types.ts';
import { expect, test, write } from './fixtures.ts';

/** Stops and starts the server, so these run one after the other on a server that nobody shares. */
test.describe.configure({ mode: 'serial' });

test('a server that stops: the stream ends, reads are offline, a write is unknown, and all goes on afterwards', async ({ deliver, api, slug }) => {
  const history = await allPages((o) => api.listEvents(slug, o), new AbortController().signal);
  const last = history.at(-1)!.event_id;
  let closed: ApiError | null = null;
  api.openEvents(slug, last, { onOpen: () => {}, onEvent: () => {}, onKeepalive: () => {}, onClose: (e) => void (closed = e) });
  await api.getProject(slug);
  await deliver.stop();
  await expect.poll(() => closed).toMatchObject({ code: 'NETWORK' });
  await expect(api.getProject(slug)).rejects.toMatchObject({ code: 'NETWORK' });
  const sent = write();
  const cancel = () => api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, sent);
  await expect(cancel()).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });

  await deliver.start();
  // The same key again: it counts once, whatever happened to the first try.
  await cancel();
  await cancel();
  const after: DeliverEvent[] = [];
  const close = api.openEvents(slug, last, { onOpen: () => {}, onEvent: (e) => void after.push(e), onKeepalive: () => {}, onClose: () => {} });
  await expect.poll(() => after.map((e) => e.type)).toEqual(['task.canceled']);
  close();
});
