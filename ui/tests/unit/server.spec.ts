import { expect, test } from '@playwright/test';
import { ApiError, BEGINNING } from '../../src/lib/api.ts';
import type { EventStream } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';

/** The client against scripted answers. What a real server says is in tests/server. */
const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const KEY = { idempotencyKey: 'web-1' };

type Answer = Response | Error | ((request: Request) => Response | Promise<Response>);
const ok = (data: unknown, next: string | null = null): Response => Response.json({ ok: true, data, meta: { project: 'p', next_cursor: next } });
const no = (status: number, code: string, details?: object): Response => Response.json({ ok: false, error: { code, message: 'x', ...(details ? { details } : {}) } }, { status });

function setup(answers: Answer[], token: string | null = 'secret', timeout?: number) {
  const seen: Request[] = [];
  const ended: (string | null)[] = [];
  const api = createServerApi(
    { token: () => token, onUnauthorized: (used) => ended.push(used) },
    {
      base: 'http://novalit.test', timeout,
      send: async (url, init) => {
        const request = new Request(url, init);
        seen.push(request);
        const answer = answers.shift();
        if (!answer) throw new Error(`Not expected: ${request.method} ${request.url}`);
        if (answer instanceof Error) throw answer;
        return typeof answer === 'function' ? answer(request) : answer;
      },
    },
  );
  return { api, seen, ended, path: (i: number) => seen[i]?.url.replace('http://novalit.test/api/v1', '') };
}
const failure = async (work: Promise<unknown>): Promise<ApiError> => {
  const e = await work.then(() => null, (x: unknown) => x);
  if (!(e instanceof ApiError)) throw new Error(`Not an ApiError: ${String(e)}`);
  return e;
};

test('a read sends the token and unpacks a page', async () => {
  const { api, seen, path } = setup([ok({ tasks: [{ task_key: 'TASK-001' }] }, 'next')]);
  const page = await api.listTasks('billing', { cursor: 'c/1', limit: 200, state: 'OPEN', spec_key: 'SPEC-001' });
  expect(path(0)).toBe('/projects/billing/tasks?state=OPEN&spec_key=SPEC-001&limit=200&cursor=c%2F1');
  expect(seen[0]?.headers.get('authorization')).toBe('Bearer secret');
  expect(seen[0]?.headers.has('idempotency-key')).toBe(false);
  expect(page).toEqual({ items: [{ task_key: 'TASK-001' }], next_cursor: 'next' });
});
test('without a token there is no header', async () => {
  const { api, seen } = setup([ok({ projects: [] })], null);
  await api.listProjects();
  expect(seen[0]?.headers.has('authorization')).toBe(false);
});
test('a token that cannot be a header is refused without a request', async () => {
  const { api, seen } = setup([], 'my tökén');
  expect((await failure(api.listProjects())).code).toBe('UNAUTHORIZED');
  expect(seen).toHaveLength(0);
});

test('a write sends its key, its body and who is acting', async () => {
  const { api, seen } = setup([ok({ task_key: 'TASK-001', state: 'CANCELED' })]);
  const done = await api.cancelTask('billing', 'TASK-001', { reason: 'Late', confirm: true }, KEY);
  const request = seen[0];
  expect(request?.method).toBe('POST');
  expect(Object.fromEntries(request?.headers ?? [])).toMatchObject({ 'idempotency-key': 'web-1', 'content-type': 'application/json', 'x-novalit-source': 'web', 'x-novalit-actor': 'you' });
  expect(await request?.json()).toEqual({ reason: 'Late', confirm: true });
  expect(done).toEqual({ task_key: 'TASK-001', state: 'CANCELED' });
});

for (const [status, code] of [
  [400, 'VALIDATION_ERROR'], [401, 'UNAUTHORIZED'], [403, 'UNAUTHORIZED'], [403, 'CONFIRM_REQUIRED'], [404, 'NOT_FOUND'], [409, 'CONFLICT'], [409, 'INVALID_TRANSITION'],
  [409, 'ARTIFACT_HASH_MISMATCH'], [409, 'IDEMPOTENCY_CONFLICT'], [422, 'SPEC_NOT_APPROVED'], [500, 'INTERNAL_ERROR'],
] as const) {
  test(`${status} ${code} becomes an ApiError with a plain sentence`, async () => {
    const { api, ended } = setup([no(status, code, { grant_key: 'GRT-001' })]);
    const e = await failure(api.verifyGrants('billing', KEY));
    expect([e.code, e.status, e.details]).toEqual([code, status, status === 401 ? {} : { grant_key: 'GRT-001' }]);
    expect(e.message).toMatch(/^[A-Z][^_]+\.$/);
    // Only a 401 is about the token. A 403 is about the address, and must not sign anybody out.
    expect(ended).toEqual(status === 401 ? ['secret'] : []);
  });
}
test('a missing thing is named', async () => {
  const { api } = setup([no(404, 'NOT_FOUND')]);
  expect((await failure(api.getTask('billing', 'TASK-999'))).message).toBe('Task number TASK-999 was not found.');
});
test('answers that are not from NovaLit', async () => {
  const page = (status: number): Response => new Response('<html>', { status, headers: { 'content-type': 'text/html' } });
  const read = async (r: Answer) => (await failure(setup([r]).api.listProjects())).code;
  const write = async (r: Answer) => (await failure(setup([r]).api.verifyGrants('billing', KEY))).code;
  expect(await read(page(502))).toBe('NETWORK');
  expect(await read(page(200))).toBe('INTERNAL_ERROR');
  expect(await read(no(418, 'TEAPOT'))).toBe('INTERNAL_ERROR');
  // The change may have been made before the answer got lost.
  expect(await write(page(504))).toBe('UNKNOWN_OUTCOME');
  expect(await write(page(500))).toBe('UNKNOWN_OUTCOME');
  expect(await write(page(200))).toBe('UNKNOWN_OUTCOME');
});

test('no answer: a read is a network error, a write is an unknown outcome', async () => {
  expect((await failure(setup([new TypeError('fetch failed')]).api.listProjects())).code).toBe('NETWORK');
  expect((await failure(setup([new TypeError('fetch failed')]).api.verifyGrants('billing', KEY))).code).toBe('UNKNOWN_OUTCOME');
  const cut = (): Response => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"ok":')); c.error(new TypeError('terminated')); } }), { headers: { 'content-type': 'application/json' } });
  expect((await failure(setup([cut]).api.listProjects())).code).toBe('NETWORK');
  expect((await failure(setup([cut]).api.verifyGrants('billing', KEY))).code).toBe('UNKNOWN_OUTCOME');
});
test('a server that never answers does not hold a request for ever', async () => {
  const never = (request: Request): Promise<Response> => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)));
  expect((await failure(setup([never], 'secret', 30).api.listProjects())).code).toBe('NETWORK');
  expect((await failure(setup([never], 'secret', 30).api.verifyGrants('billing', KEY))).code).toBe('UNKNOWN_OUTCOME');
});
test('a request that the app gave up is not an error of the server', async () => {
  const never = (request: Request): Promise<Response> => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)));
  const abort = new AbortController();
  const work = setup([never]).api.listProjects({ signal: abort.signal });
  abort.abort();
  await expect(work).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
});

test('history options are only sent when they are set', async () => {
  const { api, path } = setup([ok({ events: [] }), ok({ events: [] }), ok({ events: [] })]);
  await api.listEvents('billing', { order: 'desc', q: 'a b', type: 'task.created', limit: 50 });
  await api.listEvents('billing', { event_id: '01A' });
  await api.listEvents('billing', { q: '', type: '' });
  expect([0, 1, 2].map(path)).toEqual(['/projects/billing/events?order=desc&q=a+b&type=task.created&limit=50', '/projects/billing/events?event_id=01A', '/projects/billing/events']);
});
test('check results always include the voided ones', async () => {
  const { api, path } = setup([ok({ attestations: [] })]);
  await api.listAttestations('billing', 'TASK-001');
  expect(path(0)).toBe('/projects/billing/tasks/TASK-001/attestations?include_voided=true');
});
test('what waits for the owner comes with the plans to read, in one request', async () => {
  const plans = [{ spec_key: 'SPEC-001', title: 'T', rev: 2, created_by: 'agent', created_at: 'then' }];
  const { api, path, seen } = setup([ok({ items: [{ attention_key: 'ATN-001' }], plans }, 'more')]);
  expect(await api.listAttention('billing', 'OPEN', { limit: 200 })).toEqual({ items: [{ attention_key: 'ATN-001' }], plans, next_cursor: 'more' });
  expect(path(0)).toBe('/projects/billing/attention?status=OPEN&limit=200');
  expect(seen).toHaveLength(1);
});
test('landing without proof goes to the accept address', async () => {
  const { api, path, seen } = setup([ok({ task_key: 'TASK-001' })]);
  await api.acceptTask('billing', 'TASK-001', { comment: 'I saw it', confirm: true }, KEY);
  expect(path(0)).toBe('/projects/billing/tasks/TASK-001/accept');
  expect(await seen[0]!.json()).toEqual({ comment: 'I saw it', confirm: true });
});

// ---- the submitted file (REST contract §6.3)

const about = { media_type: 'text/plain', size_bytes: 6, submitted_at: 'then', summary: 'Done.', has_copy: true, lines: 3 };
const task = (hash: string | null, file: object | null = about): Response => ok({ task_key: 'TASK-001', title: 'T', artifact_hash: hash, file });
const text = (body: string, hash = HASH): Response => new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-novalit-artifact-hash': HASH, 'x-novalit-content-hash': hash } });
const file = async (...answers: Answer[]) => {
  const s = setup(answers);
  return { ...s, result: await s.api.getFile('p', 'TASK-001').catch((e: unknown) => e) };
};

test('file: none handed in', async () => {
  const { result, seen } = await file(task(null, null));
  expect([result, seen.length]).toEqual([null, 1]);
});
test('file: no copy, so the text is not asked for', async () => {
  const { result, seen } = await file(task(HASH, { ...about, size_bytes: null, has_copy: false, lines: null }));
  expect(result).toEqual({ task_key: 'TASK-001', artifact_hash: HASH, media_type: 'text/plain', size_bytes: null, submitted_at: 'then', summary: 'Done.', text: null, lines: null, content_hash: null });
  expect(seen).toHaveLength(1);
});
test('file: the text is asked for by its fingerprint', async () => {
  const { result, path } = await file(task(HASH), text('a\nb\nc\n', OTHER));
  expect(path(1)).toBe(`/projects/p/tasks/TASK-001/file?artifact_hash=${HASH}`);
  expect(result).toMatchObject({ text: 'a\nb\nc\n', lines: 3, size_bytes: 6, content_hash: OTHER, artifact_hash: HASH });
});
test('file: the first 200 lines, with every byte as it was sent', async () => {
  const body = `\uFEFF${Array.from({ length: 300 }, (_, i) => `${i}\r\n`).join('')}`;
  const { result } = await file(task(HASH, { ...about, lines: 300 }), text(body));
  const shown = (result as { text: string }).text;
  expect(shown.split('\n')).toHaveLength(201);
  expect(body.startsWith(shown)).toBe(true);
  expect(((await file(task(HASH), text(''))).result as { text: string }).text).toBe('');
});
test('file: one 409 loads the task again and tries once more', async () => {
  const { result, path } = await file(task(HASH), no(409, 'ARTIFACT_HASH_MISMATCH'), task(OTHER), text('new'));
  expect(path(3)).toContain(OTHER);
  expect(result).toMatchObject({ text: 'new', artifact_hash: OTHER });
});
test('file: a second 409 stops', async () => {
  const { result, seen } = await file(task(HASH), no(409, 'ARTIFACT_HASH_MISMATCH'), task(OTHER), no(409, 'ARTIFACT_HASH_MISMATCH'));
  expect(result).toMatchObject({ code: 'ARTIFACT_HASH_MISMATCH', status: 409 });
  expect(seen).toHaveLength(4);
});
test('file: a copy that is gone is no copy, and the task is read once more', async () => {
  const { result, seen } = await file(task(HASH), no(404, 'NOT_FOUND'), task(HASH));
  expect(result).toMatchObject({ text: null, size_bytes: null, lines: null, content_hash: null, summary: 'Done.' });
  expect(seen).toHaveLength(3);
});
test('file: an answer without the hash of its content is not trusted', async () => {
  const { result } = await file(task(HASH), new Response('x', { headers: { 'content-type': 'text/plain' } }));
  expect(result).toMatchObject({ code: 'INTERNAL_ERROR' });
});
test('file: the whole text is asked for by its fingerprint, and comes with every byte', async () => {
  const body = `\uFEFF${'line\r\n'.repeat(300)}`;
  const { api, path } = setup([text(body, OTHER)]);
  expect(await api.getWholeFile('p', 'TASK-001', HASH)).toEqual({ text: body, content_hash: OTHER });
  expect(path(0)).toBe(`/projects/p/tasks/TASK-001/file?artifact_hash=${HASH}`);
});
test('file: a server without this addition only knows the fingerprint', async () => {
  const { result, seen } = await file(ok({ task_key: 'TASK-001', title: 'T', artifact_hash: HASH }));
  expect(result).toMatchObject({ artifact_hash: HASH, media_type: 'application/octet-stream', size_bytes: null, submitted_at: null, text: null });
  expect(seen).toHaveLength(1);
});

test('light: a text keeps every character, and a picture is an address of its own bytes', async () => {
  const { api, path } = setup([
    new Response('\uFEFF<b>1</b>\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } }), new Response(new Uint8Array([0, 255, 128]), { headers: { 'content-type': 'image/webp' } }),
  ]);
  expect(await api.getLight('p', 'ATT-001')).toEqual({ text: '\uFEFF<b>1</b>\n' });
  expect(await api.getLight('p', 'ATT-002')).toEqual({ picture: 'data:image/webp;base64,AP+A' });
  expect(path(0)).toBe('/projects/p/results/ATT-001/light');
});
for (const type of ['image/svg+xml', 'text/html', 'image/png, text/html', '']) test(`light: "${type}" is no kind that the page shows`, async () => {
  const { api } = setup([new Response(new Uint8Array([60]), { headers: { 'content-type': type } })]);
  expect((await failure(api.getLight('p', 'ATT-001'))).code).toBe('INTERNAL_ERROR');
});

// ---- the stream (REST contract §4 and §6.4)

const event = (id: string): string => `id: ${id}\nevent: task.created\ndata: ${JSON.stringify({ event_id: id, type: 'task.created', entity_key: 'TASK-001', payload: {} })}\n\n`;
const sse = (...chunks: string[]): Response => new Response(new ReadableStream({
  async start(c) {
    for (const chunk of chunks) {
      c.enqueue(new TextEncoder().encode(chunk));
      await new Promise((done) => { setTimeout(done, 1); });
    }
    c.close();
  },
}), { headers: { 'content-type': 'text/event-stream' } });
async function follow(since: string | null, answer: Answer, change: Partial<EventStream> = {}) {
  const log: string[] = [];
  const s = setup([answer]);
  await new Promise<void>((done) => {
    s.api.openEvents('billing', since, {
      onOpen: (at) => log.push(`open ${at || 'beginning'}`), onEvent: (e) => log.push(`event ${e.event_id}`), onKeepalive: () => log.push('keepalive'),
      onClose: (e) => { log.push(`close ${e.code}`); done(); }, ...change,
    });
  });
  return { ...s, log };
}

test('stream: a start from now is complete with the start frame, not before', async () => {
  const { log, path, seen } = await follow(null, sse('id: 0', '1A\n', '\n', ': keepalive\n\n', event('01B')));
  expect(path(0)).toBe('/events?project=billing&since=now');
  expect(seen[0]?.headers.get('authorization')).toBe('Bearer secret');
  expect(log).toEqual(['open 01A', 'keepalive', 'event 01B', 'close NETWORK']);
});
test('stream: an empty start frame means the beginning', async () => {
  expect((await follow(null, sse('id:\n\n'))).log).toEqual(['open beginning', 'close NETWORK']);
});
test('stream: lost before the start frame was whole, it never opened', async () => {
  expect((await follow(null, sse('id: 01A\n'))).log).toEqual(['close NETWORK']);
  // Something else first is not a start either.
  expect((await follow(null, sse(event('01B')))).log).toEqual(['close INTERNAL_ERROR']);
});
test('stream: a known position goes into Last-Event-ID and opens at once', async () => {
  const { log, path, seen } = await follow('01A', sse(event('01B'), event('01C').slice(0, 30)));
  expect(path(0)).toBe('/events?project=billing');
  expect(seen[0]?.headers.get('last-event-id')).toBe('01A');
  expect(log).toEqual(['open 01A', 'event 01B', 'close NETWORK']);
  const start = await follow(BEGINNING, sse(event('01A')));
  expect([start.path(0), start.seen[0]?.headers.has('last-event-id'), start.log[0]]).toEqual(['/events?project=billing', false, 'open beginning']);
});
test('stream: a refusal says why', async () => {
  expect((await follow('01A', no(400, 'VALIDATION_ERROR'))).log).toEqual(['close VALIDATION_ERROR']);
  const { log, ended } = await follow('01A', no(401, 'UNAUTHORIZED'));
  expect([log, ended]).toEqual([['close UNAUTHORIZED'], ['secret']]);
  expect((await follow('01A', new Response('<html>', { headers: { 'content-type': 'text/html' } }))).log).toEqual(['close INTERNAL_ERROR']);
});
test('stream: an event that could not be applied ends the stream', async () => {
  const { log } = await follow('01A', sse(event('01B'), event('01C')), { onEvent: () => { throw new Error('broken'); } });
  expect(log).toEqual(['open 01A', 'close INTERNAL_ERROR']);
});
test('stream: after closing it nothing more is said', async () => {
  const log: string[] = [];
  const { api, seen } = setup([sse(event('01B'))]);
  const close = api.openEvents('billing', '01A', { onOpen: () => log.push('open'), onEvent: () => log.push('event'), onKeepalive: () => log.push('keepalive'), onClose: () => log.push('close') });
  close();
  await new Promise((done) => { setTimeout(done, 30); });
  expect(log).toEqual([]);
  expect(seen[0]?.signal.aborted).toBe(true);
});
