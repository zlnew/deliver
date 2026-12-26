import { untrack } from 'svelte';
import { ApiError } from './api.ts';

/** A message about waiting that shows for a moment is worse than none, so it waits this long. */
const SLOW_MS = 400;

export interface QueryOptions<T> {
  /** Identity. Two components asking for one key share one request and one result. */
  key: string;
  /** Live events and writes invalidate by tag. */
  tags: string[];
  fetch: (signal: AbortSignal) => Promise<T>;
}

const asApiError = (e: unknown): ApiError =>
  e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR', e instanceof Error ? e.message : String(e), 500);

/**
 * One server resource. `data` survives a failed refresh, so a view can keep showing it and say it
 * is out of date. `error` is about the last attempt only.
 */
export class Query<T> {
  data = $state.raw<T | undefined>(undefined);
  error = $state.raw<ApiError | null>(null);
  fetching = $state(false);
  /** True once a first load has taken longer than SLOW_MS. */
  slow = $state(false);
  updatedAt = $state(0);

  stale = $state(true);
  /** Goes up with every drop and every invalidation. An answer counts as fresh only when the request
   *  began in the current one, so a late answer to an older request can never clear `stale`. */
  #epoch = 0;
  /** The epoch in which the running request began. */
  #asked = 0;
  /** Something changed while a request was running: ask once more after it. */
  #again = false;
  #observers = 0;
  #abort: AbortController | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly key: string, private readonly tags: string[],
    private readonly load: (signal: AbortSignal) => Promise<T>,
    /** A request was answered or failed, and it was one of now. Only this is news about the server. */
    private readonly settled: (q: Query<T>) => void,
    /** Nobody looks at it any more. No news: `error` may be from long ago. */
    private readonly left: () => void,
  ) {}

  tagged(hit: Set<string>): boolean {
    return this.tags.some((tag) => hit.has(tag));
  }

  get observed(): boolean {
    return this.#observers > 0;
  }
  /** Fresh data from the last attempt. */
  get healthy(): boolean {
    return !this.stale && !this.fetching && this.error === null;
  }

  /** Something may have changed. The next one who looks asks again. */
  outdate(): void {
    this.#epoch += 1;
    this.stale = true;
  }
  /** Starts a request, unless the data is fresh or a request is running that can make it so. */
  ensure(): void {
    if (this.stale && (!this.fetching || this.#asked !== this.#epoch)) void this.refresh();
  }

  /** An event says that this changed. A running request may finish first, so that a long list also
   *  arrives while many events come in. */
  follow(): void {
    this.outdate();
    if (!this.observed) return;
    if (this.fetching) this.#again = true;
    else void this.refresh();
  }

  /** Called from an effect while a component shows this query. */
  observe(): () => void {
    this.#observers += 1;
    this.ensure();
    return () => {
      this.#observers -= 1;
      if (!this.observed) this.left();
    };
  }

  /** Starts a request and drops any older one, so a late answer can never overwrite a newer one. */
  async refresh(): Promise<void> {
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    this.fetching = true;
    this.#again = false;
    const asked = this.#epoch;
    this.#asked = asked;
    // A first load that starts over keeps its delay.
    if (this.data === undefined) this.#timer ??= setTimeout(() => (this.slow = true), SLOW_MS);
    else this.slow = false;
    try {
      const data = await this.load(abort.signal);
      if (this.#abort !== abort) return;
      this.data = data;
      this.error = null;
      this.stale = asked !== this.#epoch;
      this.updatedAt = Date.now();
    } catch (e) {
      // The failure of an older request says nothing about the connection of now.
      if (this.#abort !== abort || asked !== this.#epoch) return;
      this.error = asApiError(e);
      this.stale = true;
    } finally {
      if (this.#abort === abort) {
        this.#abort = null;
        this.fetching = false;
        this.#quiet();
        if (asked === this.#epoch) this.settled(this);
        // Somebody waits for a first answer: only a request of now can say what is wrong.
        else if (this.observed && (this.data === undefined || this.#again)) this.ensure();
      }
    }
  }

  dispose(): void {
    this.#abort?.abort();
    this.#abort = null;
    this.fetching = false;
    this.#quiet();
  }
  #quiet(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.slow = false;
  }
}

/** What a part of a page needs from any query. */
export type AnyQuery = Pick<Query<unknown>, 'data' | 'error' | 'fetching' | 'slow' | 'healthy' | 'refresh'>;

class QueryCache {
  readonly #byKey = new Map<string, Query<unknown>>();
  readonly #listeners = new Set<(q: Query<unknown>) => void>();
  readonly #leavers = new Set<() => void>();
  #pending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  get<T>({ key, tags, fetch }: QueryOptions<T>): Query<T> {
    const found = this.#byKey.get(key);
    // A key always belongs to one resource type, so the stored query has this T.
    if (found) return found as Query<T>;
    const query = new Query<T>(key, tags, fetch, (q) => this.#listeners.forEach((fn) => fn(q as Query<unknown>)), () => this.#leavers.forEach((fn) => fn()));
    this.#byKey.set(key, query as Query<unknown>);
    return query;
  }

  /** Resolves when there is something to show for it, or an error. */
  async ready<T>(options: QueryOptions<T>): Promise<T | undefined> {
    const query = this.get(options);
    query.ensure();
    while (query.data === undefined && !query.error) await new Promise<void>((done) => {
      const off = this.onSettled(() => { off(); done(); });
    });
    return query.data;
  }

  /** A request of now was answered or failed. */
  onSettled(fn: (q: Query<unknown>) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  /** A query is no longer on the screen. */
  onLeft(fn: () => void): () => void {
    this.#leavers.add(fn);
    return () => this.#leavers.delete(fn);
  }

  active(): Query<unknown>[] {
    return [...this.#byKey.values()].filter((q) => q.observed);
  }

  /** Marks matching queries stale. Visible ones reload now, the others when next shown. A burst of
   *  events within one frame or two becomes one reload. */
  invalidate(...tags: string[]): void {
    tags.forEach((tag) => this.#pending.add(tag));
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      const hit = this.#pending;
      this.#pending = new Set();
      for (const q of this.#byKey.values()) if (q.tagged(hit)) q.follow();
    }, 40);
  }
  /** The connection dropped. This only marks: nothing is read before it is back. */
  outdateAll(): void {
    for (const q of this.#byKey.values()) q.outdate();
  }
  invalidateAll(): void {
    for (const q of this.#byKey.values()) {
      q.outdate();
      if (q.observed) void q.refresh();
    }
  }

  /** Session end or project switch: abort everything and forget private data. */
  clear(keep: (key: string) => boolean = () => false): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending.clear();
    for (const [key, query] of this.#byKey) {
      if (keep(key)) continue;
      query.dispose();
      this.#byKey.delete(key);
    }
  }
}
export const queries = new QueryCache();

/** Subscribes the component to the query for the current options. Options may change over time. */
export function useQuery<T>(options: () => QueryOptions<T> | null): { readonly current: Query<T> | null } {
  const query = $derived.by(() => {
    const o = options();
    return o ? queries.get(o) : null;
  });
  $effect(() => {
    const q = query;
    return q ? untrack(() => q.observe()) : undefined;
  });
  return {
    get current() {
      return query;
    },
  };
}
