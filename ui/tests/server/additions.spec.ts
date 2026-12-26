import { allPages } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import { TEXT, expect, follow, handIn, sha256, test, write } from './fixtures.ts';

/** What this page needs from the server beyond plain lists. */
const none = new AbortController().signal;
const NEXT = 'Invoice export\nrows: 43\n';

test('a task has each check with its result, in the list and by itself', async ({ api, slug }) => {
  const rows = (await api.listTasks(slug)).items;
  const proof = { ac_key: 'AC-001', kind: 'PROOF', description: 'All rows are exported' };
  const result = (attestor: string, by_worker: boolean, summary = 'All 42 rows are there.') => expect.objectContaining({ attestor, by_worker, summary, uri: null, att_key: expect.any(String), created_at: expect.any(String) });
  expect(rows.map((t) => [t.state, t.needs_new_work, t.submitted_by])).toEqual([['DELIVERED', false, 'writer'], ['NEEDS_ATTENTION', false, 'writer'], ['OPEN', false, null], ['OPEN', false, 'writer']]);
  expect(rows.map((t) => t.checks)).toEqual([
    [{ ...proof, status: 'PASSED', result: result('reader', false) }],
    [{ ...proof, status: 'PASSED', result: result('writer', true) }, { ac_key: 'AC-002', kind: 'HUMAN', description: 'You opened the file, and it reads well', status: 'MISSING', result: null }],
    [{ ...proof, status: 'MISSING', result: null }],
    [{ ...proof, status: 'FAILED', result: result('writer', true, 'Only 40 rows are there.') }],
  ]);
  for (const t of rows) expect((await api.getTask(slug, t.task_key)).checks).toEqual(t.checks);
});
test('a plan says what is proven, for the revision that counts, also behind a draft', async ({ api, slug }) => {
  const versions = [{ rev: 1, status: 'APPROVED', approved_at: expect.any(String) }, { rev: 2, status: 'DRAFT', approved_at: null }];
  const approved = { rev: 1, proven: { done: 0, total: 1 } };
  expect((await api.listSpecs(slug)).items).toMatchObject([{ rev: 2, status: 'DRAFT', revisions: versions, approved, proven: { done: 0, total: 1 }, reqs: [{ title: 'Export all rows', proof: 'NO_PROOF' }] }]);
  const one = await api.getSpec(slug, 'SPEC-001', 1);
  // An open task failed the proof, and that stands before the task that landed with it.
  expect(one).toMatchObject({ revisions: versions, proven: { done: 0, total: 1 }, reqs: [{ proof: 'FAILED', criteria: [{ proof: 'FAILED' }, { proof: 'NO_PROOF' }] }] });
  for (const key of ['TASK-003', 'TASK-004']) await api.cancelTask(slug, key, { confirm: true, reason: 'Late' }, write());
  const { attention_key } = (await api.listAttention(slug, 'OPEN')).items[0]!;
  await api.resolveAttention(slug, attention_key, { decision: 'APPROVE', confirm: true }, write());
  expect(await api.getSpec(slug, 'SPEC-001', 1)).toMatchObject({ proven: { done: 1, total: 1 }, reqs: [{ proof: 'PROVEN' }] });
});
test('a plan to read stands with what waits for the owner', async ({ novalit, api, slug }) => {
  const plan = { spec_key: 'SPEC-001', title: 'Invoice export', rev: 2, created_by: 'writer', created_at: expect.any(String) };
  // One without a check can not be approved, so it does not wait yet.
  await novalit.call('POST', `/projects/${slug}/specs`, { title: 'Mail it', content: 'Later.' });
  expect((await api.listAttention(slug, 'OPEN')).plans).toEqual([plan]);
  expect((await api.listAttention(slug, 'RESOLVED')).plans).toEqual([]);
  await api.approveSpec(slug, 'SPEC-001', 2, { confirm: true }, write());
  expect((await api.listAttention(slug, 'OPEN')).plans).toEqual([]);
});
test('landing without proof is written down with what was missing, and only where it may', async ({ novalit, api, slug }) => {
  const accept = (key: string, comment = 'I counted them.') => api.acceptTask(slug, key, { comment, confirm: true }, write());
  await expect(accept('TASK-004', '  ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  // No work, only a yes missing, or over already.
  for (const key of ['TASK-003', 'TASK-002', 'TASK-001']) await expect(accept(key), key).rejects.toMatchObject({ status: 409 });
  expect(await accept('TASK-004')).toMatchObject({ task_key: 'TASK-004', task_state: 'DELIVERED', grant_mode: 'HUMAN_OVERRIDE', grant_key: 'GRT-002' });
  expect(await api.getGrant(slug, 'GRT-002')).toMatchObject({ mode: 'HUMAN_OVERRIDE', approved_by: 'you', override_reasons_json: [{ ac_key: 'AC-001', code: 'GATE_FAILED' }] });
  expect(await api.getTask(slug, 'TASK-004')).toMatchObject({ state: 'DELIVERED', checks: [{ status: 'FAILED' }] });
  await handIn(novalit.call, slug, 'TASK-003', { status: null });
  await accept('TASK-003');
  expect(await api.verifyGrants(slug, write())).toEqual({ verified: 3 });
});
test('a beacon can be added, and says why when its address is refused', async ({ api, slug }) => {
  await api.addWebhook(slug, { url: 'https://tools.example/novalit', events: ['task.delivered', 'spec.drafted'], secret_ref: 'env:HOOK_SECRET' }, write());
  expect((await api.listWebhooks(slug)).items.at(-1)).toMatchObject({ url: 'https://tools.example/novalit', events: ['task.delivered', 'spec.drafted'], secret_ref: 'env:HOOK_SECRET', enabled: true });
  await expect(api.addWebhook(slug, { url: 'http://tools.example/novalit', events: ['*'], secret_ref: 'env:HOOK_SECRET' }, write())).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
});
test('the submitted text comes back byte for byte, with what is known about it', async ({ novalit, api, slug }) => {
  await handIn(novalit.call, slug, 'TASK-004', { text: `\ufeff${NEXT}` });
  expect(await api.getFile(slug, 'TASK-004')).toEqual({
    task_key: 'TASK-004', artifact_hash: sha256(`\ufeff${NEXT}`), content_hash: sha256(`\ufeff${NEXT}`), media_type: 'text/plain',
    size_bytes: 27, lines: 2, text: `\ufeff${NEXT}`, submitted_at: expect.any(String), summary: 'Exports all 42 rows.',
  });
  expect(await api.getFile(slug, 'TASK-003')).toBeNull();
});
test('a file that changes between two requests is read again, once', async ({ novalit, client, slug }) => {
  let asked = 0;
  const api = createServerApi(client, {
    base: novalit.base,
    send: async (url, init) => {
      if (url.includes('/file?') && (asked += 1) === 1) await handIn(novalit.call, slug, 'TASK-004', { text: NEXT });
      return fetch(url, init);
    },
  });
  expect(await api.getFile(slug, 'TASK-004')).toMatchObject({ artifact_hash: sha256(NEXT), text: NEXT });
  expect(asked).toBe(2);
});
test('only the first lines of a long text are kept, and an empty text is still a text', async ({ novalit, api, slug }) => {
  const long = Array.from({ length: 4120 }, (_, i) => `row ${i + 1}`).join('\n');
  await handIn(novalit.call, slug, 'TASK-004', { text: long, uri: 'out/rows.csv', status: null });
  const file = (await api.getFile(slug, 'TASK-004'))!;
  expect(file).toMatchObject({ media_type: 'text/csv', size_bytes: long.length, lines: 4120, content_hash: sha256(long) });
  expect(long.startsWith(file.text!)).toBe(true);
  expect(file.text!.length).toBeLessThan(long.length);
  await handIn(novalit.call, slug, 'TASK-004', { text: '', uri: 'out/empty.md', status: null });
  expect(await api.getFile(slug, 'TASK-004')).toMatchObject({ media_type: 'text/markdown', size_bytes: 0, text: '', content_hash: sha256('') });
});
test('a file without a copy has no size and no text, and its kind comes from the name', async ({ novalit, api, slug }) => {
  await novalit.call('POST', `/projects/${slug}/tasks/TASK-003/artifact`, { artifact_uri: 'https://host/a/report.pdf?token=abc#p2', artifact_hash: sha256('pdf') });
  expect(await api.getFile(slug, 'TASK-003')).toEqual({
    task_key: 'TASK-003', artifact_hash: sha256('pdf'), content_hash: null, media_type: 'application/pdf', size_bytes: null, lines: null, text: null, submitted_at: expect.any(String), summary: null,
  });
});
test('a broken copy is shown as it is, cannot be approved, and can be sent back', async ({ novalit, api, slug }) => {
  novalit.breakCopy(slug, 'TASK-002', NEXT);
  expect(await api.getFile(slug, 'TASK-002')).toMatchObject({ artifact_hash: sha256(TEXT), content_hash: sha256(NEXT), text: NEXT });
  const { attention_key } = (await api.listAttention(slug, 'OPEN')).items.find((a) => a.task_key === 'TASK-002')!;
  await expect(api.resolveAttention(slug, attention_key, { decision: 'APPROVE', confirm: true }, write())).rejects.toMatchObject({
    code: 'ARTIFACT_HASH_MISMATCH', status: 409, details: { field: 'stored_copy', expected: sha256(TEXT), received: sha256(NEXT) },
  });
  expect(await api.resolveAttention(slug, attention_key, { decision: 'REQUEST_REVISION', comment: 'Send it again.', confirm: true }, write())).toMatchObject({ task_key: 'TASK-002' });
});
test('the history is read newest first, searched, filtered, and by exact id', async ({ api, slug }) => {
  const oldest = await allPages((o) => api.listEvents(slug, o), none);
  expect(await allPages((o) => api.listEvents(slug, { ...o, order: 'desc', limit: 7 }), none)).toEqual(oldest.toReversed());
  const found = (await api.listEvents(slug, { order: 'desc', q: 'EXPORT  invoices artifact', limit: 200 })).items;
  expect(found.map((e) => e.type)).toContain('task.artifact_submitted');
  expect((await api.listEvents(slug, { q: 'zebra' })).items).toEqual([]);
  expect((await api.listEvents(slug, { type: 'grant.issued' })).items.map((e) => e.entity_key)).toEqual(['GRT-001']);
  expect(await api.listEvents(slug, { event_id: oldest[3]!.event_id })).toEqual({ items: [oldest[3]], next_cursor: null });
  expect((await api.listEvents(slug, { event_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).items).toEqual([]);
});
test('a stream from now starts at the newest event and sends no history', async ({ api, slug }) => {
  const last = (await allPages((o) => api.listEvents(slug, o), none)).at(-1)!;
  const { seen, close } = follow(api, slug, null);
  // Fails at once on a server that refuses `since=now`.
  await expect.poll(() => seen.opened.length + (seen.closed ? 1 : 0)).toBe(1);
  expect(seen).toMatchObject({ opened: [last.event_id], events: [], closed: null });
  await api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, write());
  await expect.poll(() => seen.events.map((e) => e.type)).toEqual(['task.canceled']);
  close();
});
test('the preview names exactly the tasks that approving pauses', async ({ api, slug }) => {
  const { affected_tasks, ...about } = await api.getSpecImpact(slug, 'SPEC-001', 2);
  expect(about).toEqual({ spec_key: 'SPEC-001', rev: 2 });
  expect(affected_tasks).toContainEqual({ task_key: 'TASK-002', title: 'Export invoices as a file', state: 'NEEDS_ATTENTION', rev: 1 });
  const approved = await api.approveSpec(slug, 'SPEC-001', 2, { confirm: true }, write());
  expect(affected_tasks.map((t) => t.task_key)).toEqual(approved.drifted_tasks);
  await expect(api.getSpecImpact(slug, 'SPEC-001', 2)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
});
test('messages say what they are about', async ({ api, slug }) => {
  const rows = await allPages((o) => api.listOutbox(slug, o), none);
  expect(rows.find((r) => r.event_type === 'task.delivered')).toMatchObject({ task_key: 'TASK-001', task_title: 'Write the header' });
  expect(rows.find((r) => r.event_type === 'spec.approved')).toMatchObject({ task_key: null, task_title: null });
});
test('the report uses the words of the app', async ({ api, slug }) => {
  const report = await api.exportMarkdown(slug);
  expect(report).toMatch(/^# Report: Payments\n\n## Spec: Invoice export, version 2\n/);
  expect(report).toContain('- Write the header: Approved automatically (receipt number GRT-001)\n');
});
test('the event by its id and the receipt make the exact message', async ({ api, slug }) => {
  const [delivered] = (await api.listEvents(slug, { type: 'task.delivered' })).items;
  const [event] = (await api.listEvents(slug, { event_id: delivered!.event_id })).items;
  expect(event).toEqual(delivered);
  expect(await api.getGrant(slug, String(event!.payload['grant_key']))).toMatchObject({ task_key: 'TASK-001', grant_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
});
