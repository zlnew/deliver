import { ApiError, textBudget } from './api.ts';
import type { Api, ApiContext, ErrorCode, FileOptions, PageOptions, ReadOptions, WriteOptions } from './api.ts';
import { SseParser } from './sse.ts';
import type {
  Attestation, AttentionPage, AttentionRow, Listener, NovaLitEvent, Page, PlanToRead, QuestionToAnswer, Shown, SubmittedFile, TaskBundle,
} from './types.ts';

/** The server sends a code and a bare message ("Conflict"). These are the words people read. */
const SAYS: Record<ErrorCode, string> = {
  VALIDATION_ERROR: 'The server did not accept this request.',
  UNAUTHORIZED: 'The access token was not accepted.',
  CONFIRM_REQUIRED: 'The server asks for a confirmation first.',
  NOT_FOUND: 'This was not found.',
  CONFLICT: 'Somebody changed this first. You see how it is now.',
  INVALID_TRANSITION: 'This is no longer possible, because something changed first. You see how it is now.',
  ARTIFACT_HASH_MISMATCH: 'The file is no longer the one that you see here.',
  IDEMPOTENCY_CONFLICT: 'This was already sent with other content.',
  SPEC_NOT_APPROVED: 'The plan is not approved yet.',
  INTERNAL_ERROR: 'The server had a problem.',
  NETWORK: 'The server cannot be reached.',
  UNKNOWN_OUTCOME: 'No answer came back from the server.',
};
/** What a number such as TASK-002 is the number of. */
const KEYS: Record<string, string> = {
  TASK: 'Task number', SPEC: 'Spec number', REQ: 'Requirement number', AC: 'Check number', ATT: 'Result number',
  ATN: 'Question number', GRT: 'Record number',
};
const keyLabel = (key: string): string => KEYS[key.split('-')[0] ?? ''] ?? 'Number';
/** What a proxy answers while the server behind it is stopped. */
const NO_SERVER = [502, 503, 504];
const PICTURES = ['image/png', 'image/jpeg', 'image/webp'];
const PREVIEW_LINES = 200;
const say = (code: ErrorCode, status = 0): ApiError => new ApiError(code, SAYS[code], status);
const isCode = (code: unknown): code is ErrorCode => typeof code === 'string' && code in SAYS;

interface Envelope {
  data: unknown;
  meta?: { next_cursor?: string | null };
}
type Query = Record<string, string | number | null | undefined>;
interface Call {
  query?: Query;
  signal?: AbortSignal | undefined;
  /** Names the thing in "… was not found". */
  key?: string;
  write?: { method: 'POST' | 'DELETE'; body: object; key: string };
}
export interface ServerOptions {
  /** Empty in the browser: the page and the API have one address. */
  base?: string;
  send?: (url: string, init: RequestInit) => Promise<Response>;
  /** A request without an answer is given up after this time. */
  timeout?: number | undefined;
}

type FileSent = Omit<SubmittedFile, 'task_key' | 'artifact_hash' | 'text' | 'content_hash'> & { has_copy: boolean };
type BundleSent = TaskBundle & { file: FileSent | null };

/** The start of a text, cut after a whole line and not changed in any other way. */
function firstLines(text: string, count: number): string {
  let end = 0;
  for (let line = 0; line < count; line += 1) {
    const next = text.indexOf('\n', end);
    if (next < 0) return text;
    end = next + 1;
  }
  return text.slice(0, end);
}

/** Implements the REST and server-sent event contracts for the Api interface. */
export function createServerApi(context: ApiContext, { base = '', send = (url, init) => fetch(url, init), timeout = 30_000 }: ServerOptions = {}): Api {
  function address(path: string, query: Query = {}): string {
    const words = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== '') words.set(name, String(value));
    return `${base}/api/v1${path}${words.size ? `?${words}` : ''}`;
  }
  function refuse(token: string | null): ApiError {
    context.onUnauthorized(token);
    return say('UNAUTHORIZED', 401);
  }
  function authorized(token: string | null, headers: Record<string, string>): Record<string, string> {
    if (token === null) return headers;
    // Anything else cannot be a header, and fetch would report that as a broken connection.
    if (!/^[\x21-\x7e]+$/.test(token)) throw refuse(token);
    return { ...headers, authorization: `Bearer ${token}` };
  }

  /** An answer that says no, as an error. Null when it is not an answer of NovaLit at all. */
  async function refusal(response: Response, token: string | null, key?: string): Promise<ApiError | null> {
    const body = await response.json().catch((e: unknown) => {
      if (e instanceof SyntaxError) return null;
      throw e;
    }) as { error?: { code?: unknown; details?: Record<string, unknown> } } | null;
    if (response.status === 401) return refuse(token);
    const code = body?.error?.code;
    if (typeof code !== 'string') return null;
    if (!isCode(code)) return say('INTERNAL_ERROR', response.status);
    const text = response.status === 403 && code === 'UNAUTHORIZED' ? 'The server does not accept requests from this address.'
      : code === 'NOT_FOUND' && key ? `${/^[A-Z]+-\d+$/.test(key) ? `${keyLabel(key)} ${key}` : `Project ${key}`} was not found.` : SAYS[code];
    return new ApiError(code, text, response.status, body?.error?.details ?? {});
  }

  /** One request and all of its answer. Everything that goes wrong is an ApiError, except that the
   *  app itself gave the request up. */
  async function request<T>(path: string, { query, signal, key, write }: Call, read: (response: Response) => Promise<T>): Promise<T> {
    const token = context.token();
    const headers = authorized(token, write
      ? { accept: 'application/json', 'content-type': 'application/json', 'idempotency-key': write.key, 'x-novalit-source': 'web', 'x-novalit-actor': 'you' }
      : {});
    const limit = AbortSignal.timeout(timeout);
    // Without an answer nobody knows if a write was saved. The browser cannot tell a connection
    // that was refused from one that broke later, so for a write both are unknown.
    const lost = (): ApiError => say(write ? 'UNKNOWN_OUTCOME' : 'NETWORK');
    try {
      const response = await send(address(path, query), {
        method: write?.method ?? 'GET', headers, cache: 'no-store', signal: signal ? AbortSignal.any([signal, limit]) : limit,
        ...(write ? { body: JSON.stringify(write.body) } : {}),
      });
      if (response.ok) return await read(response);
      const error = await refusal(response, token, key);
      if (error) throw error;
      if (write || NO_SERVER.includes(response.status)) throw lost();
      throw say(response.status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR', response.status);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e instanceof ApiError) throw e;
      // An answer that cannot be read. For a write that is as good as none.
      if (e instanceof SyntaxError && !write) throw say('INTERNAL_ERROR', 500);
      throw lost();
    }
  }
  async function envelope(response: Response): Promise<Envelope> {
    const body = await response.json() as Envelope | null;
    if (!body || typeof body !== 'object' || !('data' in body)) throw new SyntaxError('Not an envelope');
    return body;
  }

  const project_ = (slug: string): string => `/projects/${encodeURIComponent(slug)}`;
  const within = (slug: string, ...parts: string[]): string => [project_(slug), ...parts.map(encodeURIComponent)].join('/');
  const get = async <T>(path: string, o?: ReadOptions, more: Call = {}): Promise<T> => (await request(path, { ...more, signal: o?.signal }, envelope)).data as T;
  const post = async <T>(path: string, body: object, o: WriteOptions, method: 'POST' | 'DELETE' = 'POST'): Promise<T> =>
    (await request(path, { write: { method, body, key: o.idempotencyKey } }, envelope)).data as T;
  async function list<T>(path: string, name: string, o: PageOptions = {}, query: Query = {}): Promise<Page<T>> {
    const { data, meta } = await request(path, { query: { ...query, limit: o.limit, cursor: o.cursor }, signal: o.signal }, envelope);
    return { items: (data as Record<string, T[]>)[name]!, next_cursor: meta?.next_cursor ?? null };
  }

  const readTask = (slug: string, key: string, o?: ReadOptions): Promise<BundleSent> => get(within(slug, 'tasks', key), o, { key });

  const getWholeFile: Api['getWholeFile'] = (slug, key, artifact_hash, o) =>
    request(within(slug, 'tasks', key, 'file'), { query: { artifact_hash }, signal: o?.signal, key }, async (response) => {
      // Not response.text(): that would drop a byte order mark, and with it the exact content.
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
      const content_hash = response.headers.get('x-novalit-content-hash');
      // Without it nobody can say that this is the file that was handed in.
      if (!content_hash) throw say('INTERNAL_ERROR', 500);
      return { text, content_hash };
    });

  async function getFile(slug: string, key: string, o?: FileOptions): Promise<SubmittedFile | null> {
    const budget = o?.budget ?? textBudget();
    let gone: string | null = null;
    for (;;) {
      const { artifact_hash, file } = await readTask(slug, key, o);
      if (!artifact_hash) return null;
      const known = {
        task_key: key, artifact_hash, media_type: file?.media_type ?? 'application/octet-stream', submitted_at: file?.submitted_at ?? null, summary: file?.summary ?? null,
      };
      if (!file?.has_copy || gone === artifact_hash) return { ...known, size_bytes: null, text: null, lines: null, content_hash: null };
      // The file keeps changing. It is not asked for again.
      if (!budget.left) throw say('ARTIFACT_HASH_MISMATCH', 409);
      budget.left -= 1;
      try {
        const { text, content_hash } = await getWholeFile(slug, key, artifact_hash, o);
        return { ...known, size_bytes: file.size_bytes, text: firstLines(text, PREVIEW_LINES), lines: file.lines, content_hash };
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if (e.code === 'NOT_FOUND') gone = artifact_hash;
        else if (e.code !== 'ARTIFACT_HASH_MISMATCH' || !budget.left) throw e;
      }
    }
  }

  const getLight: Api['getLight'] = (slug, key, o) => request(within(slug, 'results', key, 'light'), { signal: o?.signal, key }, async (response): Promise<Shown> => {
    const type = response.headers.get('content-type') ?? '';
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (/^text\/plain(;|$)/.test(type)) return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) };
    // Nothing else becomes an address that the page loads.
    if (!PICTURES.includes(type)) throw say('INTERNAL_ERROR', 500);
    return { picture: `data:${type};base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))}` };
  });

  return {
    doctor: (o) => get('/doctor', o),
    listProjects: (o) => list('/projects', 'projects', o),
    getProject: (slug, o) => get(project_(slug), o, { key: slug }),

    listSpecs: (slug, o) => list(within(slug, 'specs'), 'specs', o),
    getSpec: (slug, key, rev, o) => get(within(slug, 'specs', key), o, { key, query: { rev } }),
    approveSpec: (slug, key, rev, body, o) => post(within(slug, 'specs', key, 'revisions', String(rev), 'approve'), body, o),
    decideSpec: (slug, key, rev, body, o) => post(within(slug, 'specs', key, 'revisions', String(rev), 'decide'), body, o),
    getSpecImpact: (slug, key, rev, o) => get(within(slug, 'specs', key, 'revisions', String(rev), 'impact'), o, { key }),

    listTasks: (slug, o) => list(within(slug, 'tasks'), 'tasks', o, { state: o?.state, spec_key: o?.spec_key }),
    getTask: readTask,
    listAttestations: (slug, key, o) => list<Attestation>(within(slug, 'tasks', key, 'attestations'), 'attestations', o, { include_voided: 'true' }),
    getFile,
    getWholeFile,
    getLight,
    cancelTask: (slug, key, body, o) => post(within(slug, 'tasks', key, 'cancel'), body, o),
    acceptTask: (slug, key, body, o) => post(within(slug, 'tasks', key, 'accept'), body, o),
    answerTask: (slug, key, body, o) => post(within(slug, 'tasks', key, 'answer'), body, o),

    listAttention: async (slug, status, o): Promise<AttentionPage> => {
      const { data, meta } = await request(within(slug, 'attention'), { query: { status, limit: o?.limit, cursor: o?.cursor }, signal: o?.signal }, envelope);
      return { ...(data as { items: AttentionRow[]; plans: PlanToRead[]; questions: QuestionToAnswer[] }), next_cursor: meta?.next_cursor ?? null };
    },
    getAttention: (slug, key, o) => get(within(slug, 'attention', key), o, { key }),
    resolveAttention: (slug, key, body, o) => post(within(slug, 'attention', key, 'resolve'), body, o),

    listGrants: (slug, o) => list(within(slug, 'grants'), 'grants', o),
    getGrant: (slug, key, o) => get(within(slug, 'grants', key), o, { key }),
    verifyGrants: (slug, o) => post(within(slug, 'grants', 'verify'), {}, o),
    listEvents: (slug, o) => list(within(slug, 'events'), 'events', o, { order: o?.order, q: o?.q, type: o?.type, event_id: o?.event_id }),
    exportMarkdown: (slug, o) => request(within(slug, 'export', 'markdown'), { signal: o?.signal, key: slug }, (response) => response.text()),

    listListeners: async (slug, o) => (await get<{ listeners: Listener[] }>(within(slug, 'listeners'), o)).listeners,
    callAgain: (slug, name, o) => post(within(slug, 'listeners', name, 'again'), {}, o),
    forgetListener: (slug, name, o) => post(within(slug, 'listeners', name), {}, o, 'DELETE'),

    openEvents(slug, since, stream) {
      const abort = new AbortController();
      async function follow(): Promise<never> {
        const token = context.token();
        const headers = authorized(token, { accept: 'text/event-stream', ...(since ? { 'last-event-id': since } : {}) });
        const response = await send(address('/events', { project: slug, since: since === null ? 'now' : null }), { headers, cache: 'no-store', signal: abort.signal });
        if (!response.ok) throw (await refusal(response, token, slug)) ?? say(NO_SERVER.includes(response.status) ? 'NETWORK' : 'INTERNAL_ERROR', response.status);
        if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw say('INTERNAL_ERROR', 500);
        abort.signal.throwIfAborted();

        let started = since !== null;
        if (since !== null) stream.onOpen(since);
        const parser = new SseParser(({ id, data }) => {
          if (abort.signal.aborted) return;
          if (!started) {
            // The start frame: an id and nothing else. Only now it is known where the stream begins.
            if (id === null || data !== null) throw say('INTERNAL_ERROR', 500);
            started = true;
            stream.onOpen(id);
          } else if (data === null) stream.onKeepalive();
          else {
            const event = JSON.parse(data) as NovaLitEvent;
            if (typeof event?.event_id !== 'string' || typeof event.payload !== 'object' || !event.payload) throw say('INTERNAL_ERROR', 500);
            try {
              stream.onEvent(event);
            } catch {
              throw say('INTERNAL_ERROR', 500);
            }
          }
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) throw say('NETWORK');
          parser.push(decoder.decode(value, { stream: true }));
        }
      }
      follow().catch((e: unknown) => {
        if (abort.signal.aborted) return;
        abort.abort();
        stream.onClose(e instanceof ApiError ? e : say(e instanceof SyntaxError ? 'INTERNAL_ERROR' : 'NETWORK'));
      });
      return () => abort.abort();
    },
  };
}
