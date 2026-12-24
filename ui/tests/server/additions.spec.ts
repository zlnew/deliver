import { allPages } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import { TEXT, expect, follow, needs, sha256, test, write } from './fixtures.ts';
import type { Deliver } from './deliver.mjs';

/** What section 6 of the REST contract adds. Each test names the part of the server that it needs. */
const none = new AbortController().signal;
const NEXT = 'Invoice export\nrows: 43\n';
/** The agent hands in TASK-002 again, with the text of the file. */
async function handIn(deliver: Deliver, slug: string, text = NEXT, uri = 'billing://artifacts/invoice-export.txt'): Promise<void> {
  const { items } = await deliver.call<{ items: { attention_key: string; task_key: string }[] }>('GET', `/projects/${slug}/attention?status=OPEN`);
  const item = items.find((a) => a.task_key === 'TASK-002');
  if (item) await deliver.call('POST', `/projects/${slug}/attention/${item.attention_key}/resolve`, { decision: 'REQUEST_REVISION', confirm: true });
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-002/claim`, { agent_name: 'writer' }).catch(() => null);
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-002/artifact`, { artifact_uri: uri, artifact_hash: sha256(text), summary: 'One more row.', artifact_text: text });
}

test('A1: rows have the states of the checks, and review rows the title of the task', async ({ api, slug }) => {
  needs('A1 task titles and check states on rows');
  const gates = { SPEC: 'NONE', DETERMINISTIC: 'PASS', EVAL: 'NONE', HUMAN: 'NONE' };
  expect((await api.listTasks(slug)).items.slice(0, 3).map((t) => t.gates)).toEqual([gates, gates, { ...gates, DETERMINISTIC: 'WAIT' }]);
  expect((await api.getTask(slug, 'TASK-002')).gates).toEqual(gates);
  const row = (await api.listAttention(slug, 'OPEN')).items.find((a) => a.task_key === 'TASK-002')!;
  expect(row).toMatchObject({ task_title: 'Export invoices as a file', gates });
  expect(await api.getAttention(slug, row.attention_key)).toMatchObject({ task_title: 'Export invoices as a file', gates, task: { gates } });
});
test('A2: specs have all their versions, and projects a count of drafts', async ({ api, slug }) => {
  needs('A2 versions and draft counts');
  const versions = [{ rev: 1, status: 'APPROVED', approved_at: expect.any(String) }, { rev: 2, status: 'DRAFT', approved_at: null }];
  expect((await api.listSpecs(slug)).items[0]?.revisions).toEqual(versions);
  expect((await api.getSpec(slug, 'SPEC-001', 1)).revisions).toEqual(versions);
  expect((await api.getProject(slug)).stats.draft_specs).toBe(1);
  expect((await api.listProjects()).items.find((p) => p.slug === slug)?.stats.draft_specs).toBe(1);
});
test('A3: the submitted text comes back byte for byte, with what is known about it', async ({ deliver, api, slug }) => {
  needs('A3 text of the submitted file');
  await handIn(deliver, slug, `\ufeff${NEXT}`);
  expect(await api.getFile(slug, 'TASK-002')).toEqual({
    task_key: 'TASK-002', artifact_hash: sha256(`\ufeff${NEXT}`), content_hash: sha256(`\ufeff${NEXT}`), media_type: 'text/plain',
    size_bytes: 27, lines: 2, text: `\ufeff${NEXT}`, submitted_at: expect.any(String), summary: 'One more row.',
  });
  expect(await api.getFile(slug, 'TASK-003')).toBeNull();
});
test('A3: a file that changes between two requests is read again, once', async ({ deliver, client, slug }) => {
  needs('A3 text of the submitted file');
  await handIn(deliver, slug, TEXT);
  let asked = 0;
  const api = createServerApi(client, {
    base: deliver.base,
    send: async (url, init) => {
      if (url.includes('/file?') && (asked += 1) === 1) await handIn(deliver, slug);
      return fetch(url, init);
    },
  });
  expect(await api.getFile(slug, 'TASK-002')).toMatchObject({ artifact_hash: sha256(NEXT), text: NEXT });
  expect(asked).toBe(2);
});
test('A3: only the first lines of a long text are kept, and an empty text is still a text', async ({ deliver, api, slug }) => {
  needs('A3 text of the submitted file');
  const long = Array.from({ length: 4120 }, (_, i) => `row ${i + 1}`).join('\n');
  await handIn(deliver, slug, long, 'out/rows.csv');
  const file = (await api.getFile(slug, 'TASK-002'))!;
  expect(file).toMatchObject({ media_type: 'text/csv', size_bytes: long.length, lines: 4120, content_hash: sha256(long) });
  expect(long.startsWith(file.text!)).toBe(true);
  expect(file.text!.length).toBeLessThan(long.length);
  await handIn(deliver, slug, '', 'out/empty.md');
  expect(await api.getFile(slug, 'TASK-002')).toMatchObject({ media_type: 'text/markdown', size_bytes: 0, text: '', content_hash: sha256('') });
});
test('A3: a file without a copy has no size and no text, and its kind comes from the name', async ({ deliver, api, slug }) => {
  needs('A3 text of the submitted file');
  await deliver.call('POST', `/projects/${slug}/tasks/dispatch`, { task_keys: ['TASK-003'] });
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-003/claim`, { agent_name: 'writer' });
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-003/artifact`, { artifact_uri: 'https://host/a/report.pdf?token=abc#p2', artifact_hash: sha256('pdf') });
  expect(await api.getFile(slug, 'TASK-003')).toEqual({
    task_key: 'TASK-003', artifact_hash: sha256('pdf'), content_hash: null, media_type: 'application/pdf', size_bytes: null, lines: null, text: null, submitted_at: expect.any(String), summary: null,
  });
});
test('A3: a broken copy is shown as it is, cannot be approved, and can be sent back', async ({ deliver, api, slug }) => {
  needs('A3 text of the submitted file');
  await handIn(deliver, slug);
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-002/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(NEXT), status: 'PASS' });
  deliver.breakCopy(slug, 'TASK-002', TEXT);
  expect(await api.getFile(slug, 'TASK-002')).toMatchObject({ artifact_hash: sha256(NEXT), content_hash: sha256(TEXT), text: TEXT });
  const { attention_key } = (await api.listAttention(slug, 'OPEN')).items.find((a) => a.task_key === 'TASK-002')!;
  await expect(api.resolveAttention(slug, attention_key, { decision: 'APPROVE', confirm: true }, write())).rejects.toMatchObject({
    code: 'ARTIFACT_HASH_MISMATCH', status: 409, details: { field: 'stored_copy', expected: sha256(NEXT), received: sha256(TEXT) },
  });
  expect(await api.resolveAttention(slug, attention_key, { decision: 'REQUEST_REVISION', confirm: true }, write())).toMatchObject({ task_key: 'TASK-002' });
});
test('A4: the history is read newest first, searched, filtered, and by exact id', async ({ api, slug }) => {
  needs('A4 history and stream from now');
  const oldest = await allPages((o) => api.listEvents(slug, o), none);
  expect(await allPages((o) => api.listEvents(slug, { ...o, order: 'desc', limit: 7 }), none)).toEqual(oldest.toReversed());
  const found = (await api.listEvents(slug, { order: 'desc', q: 'EXPORT  invoices artifact', limit: 200 })).items;
  expect(found.map((e) => e.type)).toContain('task.artifact_submitted');
  expect((await api.listEvents(slug, { q: 'zebra' })).items).toEqual([]);
  expect((await api.listEvents(slug, { type: 'grant.issued' })).items.map((e) => e.entity_key)).toEqual(['GRT-001']);
  expect(await api.listEvents(slug, { event_id: oldest[3]!.event_id })).toEqual({ items: [oldest[3]], next_cursor: null });
  expect((await api.listEvents(slug, { event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).items).toEqual([]);
});
test('A4: a stream from now starts at the newest event and sends no history', async ({ api, slug }) => {
  needs('A4 history and stream from now');
  const last = (await allPages((o) => api.listEvents(slug, o), none)).at(-1)!;
  const { seen, close } = follow(api, slug, null);
  // Fails at once on a server that refuses `since=now`.
  await expect.poll(() => seen.opened.length + (seen.closed ? 1 : 0)).toBe(1);
  expect(seen).toMatchObject({ opened: [last.event_id], events: [], closed: null });
  await api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, write());
  await expect.poll(() => seen.events.map((e) => e.type)).toEqual(['task.canceled']);
  close();
});
test('A5: the preview names exactly the tasks that approving pauses', async ({ api, slug }) => {
  needs('A5 preview of an approval');
  const { affected_tasks, ...about } = await api.getSpecImpact(slug, 'SPEC-001', 2);
  expect(about).toEqual({ spec_key: 'SPEC-001', rev: 2 });
  expect(affected_tasks).toContainEqual({ task_key: 'TASK-002', title: 'Export invoices as a file', state: 'NEEDS_ATTENTION', rev: 1 });
  const approved = await api.approveSpec(slug, 'SPEC-001', 2, { confirm: true }, write());
  expect(affected_tasks.map((t) => t.task_key)).toEqual(approved.drifted_tasks);
  await expect(api.getSpecImpact(slug, 'SPEC-001', 2)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
});
test('A6: messages say what they are about', async ({ api, slug }) => {
  needs('A6 names in the message list');
  const rows = await allPages((o) => api.listOutbox(slug, o), none);
  expect(rows.find((r) => r.event_type === 'task.delivered')).toMatchObject({ task_key: 'TASK-001', task_title: 'Write the header' });
  expect(rows.find((r) => r.event_type === 'spec.approved')).toMatchObject({ task_key: null, task_title: null });
});
test('A7: the report uses the words of the app', async ({ api, slug }) => {
  needs('A7 words of the report');
  const report = await api.exportMarkdown(slug);
  expect(report).toMatch(/^# Report: Payments\n\n## Spec: Invoice export, version 2\n/);
  expect(report).toContain('- Write the header: Approved automatically (receipt number GRT-001)\n');
});
test('A8: the event by its id and the receipt make the exact message', async ({ api, slug }) => {
  needs('A4 history and stream from now', 'A8 exact message');
  const [delivered] = (await api.listEvents(slug, { type: 'task.delivered' })).items;
  const [event] = (await api.listEvents(slug, { event_id: delivered!.event_id })).items;
  expect(event).toEqual(delivered);
  expect(await api.getGrant(slug, String(event!.payload['grant_key']))).toMatchObject({ task_key: 'TASK-001', grant_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
});
