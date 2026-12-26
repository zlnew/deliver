import { ApiError, BEGINNING } from '../lib/api.ts';
import type { Api, ApiContext, EventStream, PageOptions, ReadOptions, WriteOptions } from '../lib/api.ts';
import type { Page } from '../lib/types.ts';
import type { Controls } from './controls.svelte.ts';
import { linesOf } from '../lib/pages.ts';
import { hashOf, missing } from './store.ts';
import type { Store } from './store.ts';

const offline = (): ApiError => new ApiError('NETWORK', 'The server cannot be reached.');
const KEEPALIVE_MS = 15_000;

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, { once: true });
  });
}

/** The simulated server behind the Api interface. No request leaves the page. */
export function createMockApi(store: Store, controls: Controls, context: ApiContext): Api {
  const answered = new Map<string, unknown>();

  const wait = (signal?: AbortSignal): Promise<void> => {
    const [min, max] = controls.range;
    return delay(controls.offline ? 60 : min + Math.random() * (max - min), signal);
  };
  function authorize(token: string | null): void {
    // Any token works on the simulated server, except this one, which shows the refusal.
    if (!controls.requireToken || (token !== null && token !== 'expired')) return;
    context.onUnauthorized(token);
    throw new ApiError('UNAUTHORIZED', 'The access token was not accepted.', 401);
  }
  function readFault(token: string | null): void {
    const fault = controls.takeReadFault();
    if (fault === 'UNAUTHORIZED') {
      context.onUnauthorized(token);
      throw new ApiError('UNAUTHORIZED', 'The access token was not accepted.', 401);
    }
    if (fault) throw new ApiError(fault, 'The server had a problem.', 500);
  }

  async function read<T>(work: () => T, o?: ReadOptions): Promise<T> {
    const token = context.token();
    const { gate } = controls;
    await wait(o?.signal);
    await gate;
    if (controls.offline) throw offline();
    authorize(token);
    readFault(token);
    return structuredClone(work());
  }

  async function write<T>(work: () => T, { idempotencyKey }: WriteOptions): Promise<T> {
    const token = context.token();
    await wait();
    if (controls.offline) throw offline();
    authorize(token);
    if (answered.has(idempotencyKey)) return structuredClone(answered.get(idempotencyKey)) as T;
    const lost = new ApiError('UNKNOWN_OUTCOME', 'No answer came back from the server.');
    const fault = controls.takeWriteFault();
    if (fault === 'lost-request') throw lost;
    if (fault === 'conflict') throw new ApiError('CONFLICT', 'Somebody changed this first. You see how it is now.', 409);
    readFault(token);
    const result = structuredClone(work());
    answered.set(idempotencyKey, result);
    if (fault === 'lost-reply') throw lost;
    return result;
  }

  /** The cursor is the last id, exclusive, in ascending order (REST §2). */
  const page = <T>(rows: T[], id: (row: T) => string, o: PageOptions = {}): Page<T> => {
    const limit = Math.min(o.limit ?? 50, 200);
    const start = o.cursor ? rows.findIndex((r) => id(r) === o.cursor) + 1 : 0;
    const items = rows.slice(start, start + limit);
    const last = items.at(-1);
    return { items, next_cursor: last && start + limit < rows.length ? id(last) : null };
  };

  return {
    doctor: (o) => read(() => ({ schema_version: 3, quick_check: 'ok', grant_chain_ok: true }), o),
    listProjects: (o) => read(() => page(store.projects.map((p) => store.view(p)), (p) => p.slug, o), o),
    getProject: (slug, o) => read(() => store.view(store.project(slug)), o),

    listSpecs: (slug, o) => read(() => page(store.specs(slug), (s) => s.spec_key, o), o),
    getSpec: (slug, key, rev, o) => read(() => store.spec(slug, key, rev), o),
    approveSpec: (slug, key, rev, _body, o) => write(() => store.approve(slug, key, rev), o),
    decideSpec: (slug, key, rev, body, o) => write(() => store.turn(slug, key, rev, body.decision, body.comment), o),
    answerTask: (slug, key, body, o) => write(() => store.answer(slug, key, body.answer), o),
    listListeners: (slug, o) => read(() => structuredClone(store.project(slug).listeners), o),
    callAgain: (slug, name, o) => write(() => store.callAgain(slug, name), o),
    forgetListener: (slug, name, o) => write(() => store.forget(slug, name), o),
    getSpecImpact: (slug, key, rev, o) => read(() => store.impact(slug, key, rev), o),

    listTasks: (slug, o) => read(() => page(store.tasks(slug, o?.state, o?.spec_key), (t) => t.task_key, o), o),
    getTask: (slug, key, o) => read(() => store.task(slug, key), o),
    listAttestations: (slug, key, o) => read(() => page(store.results(slug, key), (r) => r.att_key, o), o),
    getFile: (slug, key, o) => read(() => {
      const { artifact_hash, file } = store.find(slug, key);
      if (!artifact_hash || !file) return null;
      const lines = file.text === null ? null : linesOf(file.text);
      return {
        task_key: key, artifact_hash, media_type: 'text/markdown', size_bytes: file.text === null ? null : new TextEncoder().encode(file.text).length, submitted_at: file.at, summary: file.summary,
        text: lines && (lines.length > 200 ? `${lines.slice(0, 200).join('\n')}\n` : file.text), lines: lines?.length ?? null, content_hash: file.text === null ? null : hashOf(file.text),
      };
    }, o),
    getWholeFile: (slug, key, hash, o) => read(() => {
      const { artifact_hash, file } = store.find(slug, key);
      if (artifact_hash !== hash) throw new ApiError('ARTIFACT_HASH_MISMATCH', 'The file is no longer the one that you see here.', 409);
      if (file?.text == null) throw missing(key);
      return { text: file.text, content_hash: hashOf(file.text) };
    }, o),
    getLight: (slug, key, o) => read(() => store.light(slug, key), o),
    cancelTask: (slug, key, body, o) => write(() => store.cancel(slug, key, body.reason), o),
    acceptTask: (slug, key, body, o) => write(() => store.accept(slug, key, body.comment), o),

    listAttention: (slug, status, o) => read(() => ({ ...page(store.project(slug).attention.filter((a) => a.status === status), (a) => a.attention_key, o), plans: o?.cursor || status !== 'OPEN' ? [] : store.plans(slug), questions: o?.cursor || status !== 'OPEN' ? [] : store.questions(slug) }), o),
    getAttention: (slug, key, o) => read(() => {
      const item = store.item(slug, key);
      return { ...item, task: store.row(slug, store.find(slug, item.task_key)), attestations: store.results(slug, item.task_key) };
    }, o),
    resolveAttention: (slug, key, body, o) => write(() => store.decide(slug, key, body), o),

    listGrants: (slug, o) => read(() => page(store.project(slug).grants, (g) => g.grant_key, o), o),
    getGrant: (slug, key, o) => read(() => {
      const found = store.project(slug).grants.find((g) => g.grant_key === key);
      if (!found) throw missing(key);
      return found;
    }, o),
    verifyGrants: (slug, o) => write(() => ({ verified: store.verify(slug) }), o),
    listEvents: (slug, o) => read(() => page(store.events(slug, o), (e) => e.event_id, o), o),
    exportMarkdown: (slug, o) => read(() => `# ${store.project(slug).name}\n`, o),


    openEvents(slug: string, since: string | null, stream: EventStream) {
      controls.starts.push(since);
      let open = false;
      let closed = false;
      const stop: (() => void)[] = [];
      const close = (): void => {
        closed = true;
        stop.forEach((fn) => fn());
      };
      const drop = (): void => {
        if (closed) return;
        close();
        stream.onClose(offline());
      };
      const start = setTimeout(() => {
        if (controls.offline) {
          drop();
          return;
        }
        if (since && controls.forgetPosition) {
          controls.forgetPosition = false;
          close();
          stream.onClose(new ApiError('VALIDATION_ERROR', 'The server did not accept this request.', 400));
          return;
        }
        open = true;
        stream.onOpen(since ?? store.project(slug).events.at(-1)?.event_id ?? BEGINNING);
        // Replay what happened while the client was away, then follow.
        if (since !== null) store.events(slug).filter((e) => e.event_id > since).forEach((e) => stream.onEvent(structuredClone(e)));
      }, 40 + controls.latency / 4 + controls.startDelay);
      const keepalive = setInterval(() => open && stream.onKeepalive(), KEEPALIVE_MS);
      stop.push(
        () => clearTimeout(start),
        () => clearInterval(keepalive),
        controls.onOffline(drop),
        store.subscribe((e) => {
          if (open && e.project === slug) stream.onEvent(structuredClone(e));
        }),
      );
      return close;
    },
  };
}
