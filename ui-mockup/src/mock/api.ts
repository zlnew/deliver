import { ApiError } from '../lib/api.ts';
import type { Api, ApiContext, EventStream, PageOptions, ReadOptions, WriteOptions } from '../lib/api.ts';
import type { Page } from '../lib/types.ts';
import type { Controls } from './controls.svelte.ts';
import { missing } from './store.ts';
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
    // Any token works in the mockup, except this one, which shows the refusal.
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
    await wait(o?.signal);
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
    if (fault === 'conflict') throw new ApiError('CONFLICT', 'Someone changed this first. Load it again and review.', 409);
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
    doctor: (o) => read(() => {
      const chainOk = store.projects.every((p) => {
        try {
          store.verify(p.slug);
          return true;
        } catch {
          return false;
        }
      });
      return { schema_version: 1, quick_check: 'ok', wal_pages: 12, grant_chain_ok: chainOk, outbox: store.outboxCounts() };
    }, o),
    listProjects: (o) => read(() => page(store.projects.map((p) => store.viewProject(p)), (p) => p.slug, o), o),
    getProject: (slug, o) => read(() => store.viewProject(store.project(slug)), o),

    listRefs: (slug, o) => read(() => page(store.project(slug).refs.map((r) => store.viewRef(r)), (r) => r.ref_key, o), o),
    getRef: (slug, key, o) => read(() => {
      const ref = store.project(slug).refs.find((r) => r.ref_key === key);
      if (!ref) throw missing(key);
      return ref;
    }, o),

    listSpecs: (slug, o) => read(() => page(store.project(slug).specs.map((s) => store.viewSpec(s)), (s) => s.spec_key, o), o),
    getSpec: (slug, key, rev, o) => read(() => store.specDetail(slug, key, rev), o),
    approveSpec: (slug, key, rev, body, o) => write(() => store.approveSpec(slug, key, rev, body.note ?? null), o),

    listTasks: (slug, o) => read(() => {
      const p = store.project(slug);
      return page(p.tasks.filter((t) => !o?.state || t.state === o.state).map((t) => store.viewTask(p, t)), (t) => t.task_key, o);
    }, o),
    getTask: (slug, key, o) => read(() => store.taskBundle(slug, key), o),
    listAttestations: (slug, key, o) => read(() => page(store.project(slug).attestations.filter((a) => a.task_key === key), (a) => a.att_key, o), o),
    getFile: async (slug, key, o) => {
      await read(() => null, o);
      return store.file(slug, key);
    },
    dispatch: (slug, body, o) => write(() => store.dispatch(slug, body.task_keys), o),
    cancelTask: (slug, key, body, o) => write(() => store.cancelTask(slug, key, body.reason), o),

    listAttention: (slug, status, o) => read(() => {
      const p = store.project(slug);
      return page(p.attention.filter((a) => a.status === status).map((a) => store.viewAttention(p, a)), (a) => a.attention_key, o);
    }, o),
    getAttention: (slug, key, o) => read(() => store.attentionDetail(slug, key), o),
    resolveAttention: (slug, key, body, o) => write(() => store.resolve(slug, key, body), o),

    listGrants: (slug, o) => read(() => page(store.project(slug).grants, (g) => g.grant_key, o), o),
    verifyGrants: (slug, o) => write(() => store.verify(slug), o),
    listEvents: (slug, o) => read(() => page(store.project(slug).events, (e) => e.event_id, o), o),
    exportMarkdown: (slug, o) => read(() => store.exportMarkdown(slug), o),

    listWebhooks: (slug, o) => read(() => page(store.project(slug).webhooks, (w) => w.wh_key, o), o),
    listOutbox: (slug, o) => read(() => page(store.project(slug).outbox, (x) => x.id, o), o),
    flushWebhooks: (slug, body, o) => write(() => store.flush(slug, body.retry_dead === true), o),
    disableWebhook: (slug, key, _body, o) => write(() => store.disableWebhook(slug, key), o),

    openEvents(slug: string, since: string | null, stream: EventStream) {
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
        open = true;
        stream.onOpen();
        // Replay what happened while the client was away, then follow.
        if (since) store.project(slug).events.filter((e) => e.event_id > since).forEach((e) => stream.onEvent(structuredClone(e)));
      }, 40 + controls.latency / 4);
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
