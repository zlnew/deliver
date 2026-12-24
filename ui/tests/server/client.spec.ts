import { ApiError, BEGINNING, allPages } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import { TEXT, expect, follow, sha256, test, write } from './fixtures.ts';

/** What the client and the server of today have to agree on (REST contract, sections 2 to 5). */
const none = new AbortController().signal;
const refusal = async (call: Promise<unknown>): Promise<ApiError> => {
  const e = await call.then(() => null, (error: unknown) => error);
  if (!(e instanceof ApiError)) throw new Error(`Expected an ApiError, got ${String(e)}`);
  return e;
};

test('a wrong token is refused and named; the right one reads', async ({ deliver, client, api, slug }) => {
  const wrong = createServerApi({ ...client, token: () => 'not-the-token' }, { base: deliver.base });
  expect(await refusal(wrong.listProjects())).toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
  expect(client.refused).toEqual(['not-the-token']);
  expect((await api.listProjects()).items.map((p) => p.slug)).toContain(slug);
  expect((await api.getProject(slug)).stats).toMatchObject({ open_attention: 2, latest_grants: [{ grant_key: 'GRT-001', task_key: 'TASK-001', mode: 'AUTO' }] });
});
test('every list and detail can be read', async ({ api, slug }) => {
  const doctor = await api.doctor();
  expect(doctor.grant_chain_ok).toBe(true);
  expect(doctor.outbox).toEqual(expect.any(Object));
  expect(await api.getRef(slug, 'REF-001')).toMatchObject({ title: 'Export rules', text_excerpt: 'All rows.' });
  expect((await api.listRefs(slug)).items).toHaveLength(1);
  expect((await api.listSpecs(slug)).items).toMatchObject([{ spec_key: 'SPEC-001', title: 'Invoice export' }]);
  const spec = await api.getSpec(slug, 'SPEC-001', 1);
  expect(spec).toMatchObject({ rev: 1, status: 'APPROVED', content: 'People can export invoices.' });
  expect(spec.reqs[0]?.criteria[0]).toMatchObject({ ac_key: 'AC-001', kind: 'DETERMINISTIC' });
  expect(await api.getSpec(slug, 'SPEC-001', 2)).toMatchObject({ rev: 2, status: 'DRAFT' });
  const task = await api.getTask(slug, 'TASK-002');
  expect(task).toMatchObject({ state: 'NEEDS_ATTENTION', artifact_hash: sha256(TEXT), grant: null, attention: { reasons: [{ code: 'LOW_RISK_REQUIRED' }] } });
  expect(task.criteria[0]).toMatchObject({ ac_key: 'AC-001', description: 'All rows are exported' });
  const open = (await api.listAttention(slug, 'OPEN')).items;
  expect(open.map((a) => a.task_key).sort()).toEqual(['TASK-002', 'TASK-005']);
  const item = await api.getAttention(slug, open.find((a) => a.task_key === 'TASK-002')!.attention_key);
  expect(item).toMatchObject({ task_title: 'Export invoices as a file', task: { criteria: [{ ac_key: 'AC-001' }] }, attestations: [{ status: 'PASS', voided_at: null }] });
  expect((await api.listAttention(slug, 'RESOLVED')).items).toEqual([]);
  expect((await api.listWebhooks(slug)).items).toMatchObject([{ wh_key: 'WH-001', enabled: true }]);
  expect((await api.listOutbox(slug)).items[0]).toMatchObject({ wh_key: 'WH-001', status: 'PENDING' });
  expect(await api.exportMarkdown(slug)).toContain('Invoice export');
});
test('receipts: list, detail, chain, and the results they name', async ({ api, slug }) => {
  const [grant] = (await api.listGrants(slug)).items;
  expect(grant).toMatchObject({ grant_key: 'GRT-001', task_key: 'TASK-001', mode: 'AUTO', prev_hash: 'GENESIS' });
  expect(await api.getGrant(slug, 'GRT-001')).toEqual(grant);
  expect(await api.verifyGrants(slug, write())).toEqual({ verified: 1 });
  const results = (await api.listAttestations(slug, 'TASK-001')).items;
  // Receipts name results by id, not by number.
  expect(grant!.attestation_ids).toEqual(results.map((a) => a.id));
});
test('all pages are read, and none twice', async ({ api, slug }) => {
  const tasks = await allPages((o) => api.listTasks(slug, { ...o, limit: 2 }), none);
  expect(tasks.map((t) => t.task_key)).toEqual(['TASK-001', 'TASK-002', 'TASK-003', 'TASK-004', 'TASK-005']);
  expect((await api.listTasks(slug, { state: 'READY' })).items.map((t) => t.task_key)).toEqual(['TASK-003']);
});
test('refusals keep their code, status and details, in plain words', async ({ api, slug }) => {
  expect(await refusal(api.getTask(slug, 'TASK-999'))).toMatchObject({ code: 'NOT_FOUND', status: 404 });
  expect((await refusal(api.getTask(slug, 'TASK-999'))).message).toBe('Task number TASK-999 was not found.');
  expect((await refusal(api.getProject('nowhere'))).message).toBe('Project nowhere was not found.');
  expect(await refusal(api.listTasks(slug, { cursor: 'broken' }))).toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  expect(await refusal(api.approveSpec(slug, 'SPEC-001', 2, { confirm: false } as unknown as { confirm: true }, write()))).toMatchObject({ code: 'CONFIRM_REQUIRED' });
  expect(await refusal(api.approveSpec(slug, 'SPEC-001', 1, { confirm: true }, write()))).toMatchObject({ code: 'INVALID_TRANSITION', status: 409 });
  expect(await refusal(api.cancelTask(slug, 'TASK-001', { confirm: true, reason: 'Late' }, write()))).toMatchObject({ code: 'INVALID_TRANSITION' });
});
test('a write counts once per key, and the same key with other content is refused', async ({ api, slug }) => {
  const once = write();
  const first = await api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, once);
  expect(await api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, once)).toEqual(first);
  expect(await refusal(api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'Other' }, once))).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
  const cancels = (await allPages((o) => api.listEvents(slug, o), none)).filter((e) => e.type === 'task.canceled');
  expect(cancels).toMatchObject([{ actor: 'you', source: 'web' }]);
});
test('approving gives a receipt, and says who did it', async ({ api, slug }) => {
  const item = (await api.listAttention(slug, 'OPEN')).items.find((a) => a.task_key === 'TASK-002')!;
  const done = await api.resolveAttention(slug, item.attention_key, { decision: 'APPROVE', comment: 'Good', confirm: true }, write());
  expect(done).toMatchObject({ attention_key: item.attention_key, task_key: 'TASK-002', task_state: 'DELIVERED', grant_key: 'GRT-002', grant_mode: 'HUMAN_APPROVED' });
  expect(await api.getGrant(slug, 'GRT-002')).toMatchObject({ approved_by: 'you', override_reasons_json: null });
  expect(await api.getAttention(slug, item.attention_key)).toMatchObject({ status: 'RESOLVED', decision: 'APPROVE', resolved_by: 'you', resolved_src: 'web', comment: 'Good' });
  expect(await refusal(api.resolveAttention(slug, item.attention_key, { decision: 'APPROVE', confirm: true }, write()))).toMatchObject({ status: 409 });
});
test('asking for changes and answering a question send the task back', async ({ api, slug }) => {
  for (const item of (await api.listAttention(slug, 'OPEN')).items) {
    const done = await api.resolveAttention(slug, item.attention_key, { decision: 'REQUEST_REVISION', comment: 'By date.', confirm: true }, write());
    expect(done.grant_key).toBeUndefined();
    expect((await api.getTask(slug, item.task_key)).state).toBe(done.task_state);
  }
  expect((await api.listAttention(slug, 'OPEN')).items).toEqual([]);
});
test('approving a version pauses what followed the old one, and the task can be moved over', async ({ api, slug }) => {
  const approved = await api.approveSpec(slug, 'SPEC-001', 2, { confirm: true, note: 'Newest first' }, write());
  expect(approved).toMatchObject({ spec_key: 'SPEC-001', rev: 2, status: 'APPROVED' });
  expect(approved.drifted_tasks).toContain('TASK-002');
  const item = (await api.listAttention(slug, 'OPEN')).items.find((a) => a.task_key === 'TASK-002')!;
  expect(item.reasons.map((r) => r.code)).toContain('SPEC_DRIFT');
  const spec = await api.getSpec(slug, 'SPEC-001', 2);
  await api.resolveAttention(slug, item.attention_key, { decision: 'REPIN_SPEC', to_rev: 2, ac_keys: spec.reqs[0]!.criteria.map((c) => c.ac_key), confirm: true }, write());
  const task = await api.getTask(slug, 'TASK-002');
  expect(task).toMatchObject({ rev: 2, artifact_hash: null });
  // The results of the removed file are kept, and are not counted.
  const results = (await api.listAttestations(slug, 'TASK-002')).items;
  expect(results).toHaveLength(1);
  expect(results[0]?.voided_at).not.toBeNull();
  expect(await api.getFile(slug, 'TASK-002')).toBeNull();
});
test('starting tasks reports each one that was not started, in words', async ({ api, slug }) => {
  const report = await api.dispatch(slug, { task_keys: ['TASK-003', 'TASK-004'] }, write());
  expect(report.dispatched).toEqual(['TASK-003']);
  expect(report.blocked).toHaveLength(1);
  expect(report.blocked[0]?.task_key).toBe('TASK-004');
  expect(report.blocked[0]?.reason).toMatch(/^[a-z ]+$/);
});
test('messages can be sent again and a receiver turned off', async ({ api, slug }) => {
  expect(await api.flushWebhooks(slug, { retry_dead: true }, write())).toEqual(expect.any(Object));
  await api.disableWebhook(slug, 'WH-001', { confirm: true }, write());
  expect((await api.listWebhooks(slug)).items.filter((w) => w.enabled)).toEqual([]);
});
test('a file without a copy still says which file it is', async ({ api, slug }) => {
  expect(await api.getFile(slug, 'TASK-002')).toMatchObject({ artifact_hash: sha256(TEXT), text: null, size_bytes: null });
});

// ---- the event stream

test('stream: from the beginning, then new events as they happen, and nothing after closing', async ({ deliver, api, slug }) => {
  const history = await allPages((o) => api.listEvents(slug, o), none);
  const { seen, close } = follow(api, slug, BEGINNING);
  await expect.poll(() => seen.events).toEqual(history);
  expect(seen.opened).toEqual([BEGINNING]);
  await api.cancelTask(slug, 'TASK-003', { confirm: true, reason: 'No longer needed' }, write());
  await expect.poll(() => seen.events.at(-1)?.type).toBe('task.canceled');
  close();
  const count = seen.events.length;
  await deliver.call('POST', `/projects/${slug}/tasks/TASK-004/cancel`, { confirm: true, reason: 'Late' });
  await new Promise((done) => setTimeout(done, 300));
  expect(seen).toMatchObject({ closed: null });
  expect(seen.events).toHaveLength(count);
});
test('stream: from a known position only what came after it', async ({ api, slug }) => {
  const history = await allPages((o) => api.listEvents(slug, o), none);
  const { seen, close } = follow(api, slug, history.at(-3)!.event_id);
  await expect.poll(() => seen.events).toEqual(history.slice(-2));
  close();
});
test('stream: a position that the server does not know is refused as such', async ({ api, slug }) => {
  const { seen } = follow(api, slug, '01ARZ3NDEKTSV4RRFFQ69G5FAV');
  await expect.poll(() => seen.closed).toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  expect(seen.opened).toEqual([]);
});
test('stream: a wrong token is refused', async ({ deliver, client, slug }) => {
  const { seen } = follow(createServerApi({ ...client, token: () => 'not-the-token' }, { base: deliver.base }), slug, BEGINNING);
  await expect.poll(() => seen.closed).toMatchObject({ code: 'UNAUTHORIZED' });
  expect(client.refused).toEqual(['not-the-token']);
});
test('stream: a quiet stream says that it is alive', async ({ api, slug }) => {
  const last = (await allPages((o) => api.listEvents(slug, o), none)).at(-1)!;
  const { seen, close } = follow(api, slug, last.event_id);
  await expect.poll(() => seen.keepalives, { timeout: 20_000 }).toBeGreaterThan(0);
  expect(seen).toMatchObject({ events: [], closed: null });
  close();
});
