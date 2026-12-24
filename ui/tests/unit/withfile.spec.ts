import { expect, test } from '@playwright/test';
import { createServerApi } from '../../src/lib/server.ts';
import type { TaskBundle } from '../../src/lib/types.ts';
import { withFile } from '../../src/lib/withfile.ts';

/** The review and its file, read side by side with the real client (REST contract §6.3). One
 *  refresh is all there is for both together. */
const [ONE, TWO, THREE] = ['1', '2', '3'].map((d) => d.repeat(64)) as [string, string, string];

/** `items`: the file that each read of the review names. `files`: the same for each read of the
 *  task before its text. `texts`: what each request for the text gets. The last one repeats. */
async function race(items: string[], files: string[], texts: ('ok' | 409 | 404)[]) {
  const next = <T>(list: T[], n: number): T => list[Math.min(n, list.length - 1)]!;
  const count = { item: 0, task: 0, text: 0 };
  const api = createServerApi({ token: () => null, onUnauthorized: () => {} }, {
    base: 'http://deliver.test',
    send: async (address) => {
      const url = new URL(address);
      if (!url.pathname.endsWith('/file')) {
        const artifact_hash = next(files, count.task++);
        return Response.json({ ok: true, data: { task_key: 'TASK-001', artifact_hash, file: { media_type: 'text/plain', size_bytes: 1, has_copy: true, lines: 1, submitted_at: 'then', summary: null } } });
      }
      const answer = next(texts, count.text++);
      if (answer !== 'ok') return Response.json({ ok: false, error: { code: answer === 409 ? 'ARTIFACT_HASH_MISMATCH' : 'NOT_FOUND', message: 'x' } }, { status: answer });
      return new Response('x', { headers: { 'x-deliver-content-hash': url.searchParams.get('artifact_hash')! } });
    },
  });
  const read = async () => ({ task: { task_key: 'TASK-001', artifact_hash: next(items, count.item++) } as TaskBundle });
  const found = await withFile((key, o) => api.getFile('p', key, o), new AbortController().signal, read, (x) => x.task, 'TASK-001');
  return { hash: found.task.artifact_hash, file: found.file?.artifact_hash ?? null, moved: found.moved, texts: count.text };
}

test('nothing changes: one read of each', async () => {
  expect(await race([ONE], [ONE], ['ok'])).toEqual({ hash: ONE, file: ONE, moved: false, texts: 1 });
});
test('the file refreshed itself after a 409, and the review only has to catch up: no third text request', async () => {
  expect(await race([ONE, TWO], [ONE, TWO], [409, 'ok'])).toEqual({ hash: TWO, file: TWO, moved: false, texts: 2 });
});
test('the file refreshed itself after a 409, and changed again: the view is dropped, not refreshed a second time', async () => {
  expect(await race([ONE, THREE], [ONE, TWO, THREE], [409, 'ok', 'ok'])).toEqual({ hash: THREE, file: null, moved: true, texts: 2 });
});
test('the two were about different files, and the refresh gets a 409: the view is dropped at once', async () => {
  expect(await race([TWO, TWO, THREE], [ONE, TWO, THREE], ['ok', 409, 'ok'])).toEqual({ hash: THREE, file: null, moved: true, texts: 2 });
});
test('the two were about different files: one refresh of both', async () => {
  expect(await race([TWO], [ONE, TWO], ['ok'])).toEqual({ hash: TWO, file: TWO, moved: false, texts: 2 });
});
test('two 409s: the view is dropped and shows the newest review', async () => {
  expect(await race([ONE, THREE], [ONE, TWO], [409])).toEqual({ hash: THREE, file: null, moved: true, texts: 2 });
});
test('a copy that is gone uses the refresh too', async () => {
  expect(await race([ONE, THREE], [ONE, TWO], [404, 409])).toEqual({ hash: THREE, file: null, moved: true, texts: 2 });
  expect(await race([ONE], [ONE], [404])).toEqual({ hash: ONE, file: ONE, moved: false, texts: 1 });
});
