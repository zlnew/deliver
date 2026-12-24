import { untrack } from 'svelte';
import { ApiError } from './api.ts';

/** A skeleton that shows for a moment is worse than none, so it waits this long. */
export const SKELETON_DELAY_MS = 150;

export interface QueryOptions<T> {
  /** Identity. Two components asking for one key share one request and one result. */
  key: string;
  /** Live events and writes invalidate by tag. */
  tags: string[];
  /** More tags, for what only the answer tells: from a link, a review does not know its task yet. */
  tagsOf?: (data: T) => string[];
  fetch: (signal: AbortSignal) => Promise<T>;
  /** Shows the data of this query until its own is there: the same list with another filter. */
  after?: Query<T> | null;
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
  /** True once a first load has taken longer than SKELETON_DELAY_MS. */
  slow = $state(false);
  updatedAt = $state(0);

  stale = $state(true);
  /** The data was asked for before the connection dropped, so a change may have been missed. An
   *  answer that was on its way during the drop is doubted too. Only an answer to a request that
   *  began after the drop ends it. Coming back does not: it makes everything stale, which starts
   *  such a request for what is on screen, and for the rest when it is shown again. */
  doubted = $state(false);
  /** Goes up with every drop and every invalidation. An answer counts as fresh only when the request
   *  began in the current one, so a late answer to an older request can never clear `stale`. */
  #epoch = 0;
  /** The epoch in which the running request began. */
  #asked = 0;
  #dropped = 0;
  #observers = 0;
  #abort: AbortController | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly key: string, private readonly tags: string[], private readonly tagsOf: (data: T) => string[],
    private readonly load: (signal: AbortSignal) => Promise<T>,
    /** A request was answered or failed, and it was one of now. Only this is news about the server. */
    private readonly settled: (q: Query<T>) => void,
    /** Nobody looks at it any more. No news: `error` may be from long ago. */
    private readonly left: () => void,
  ) {}

  tagged(hit: Set<string>): boolean {
    return [...this.tags, ...(this.data === undefined ? [] : this.tagsOf(this.data))].some((tag) => hit.has(tag));
  }

  get observed(): boolean {
    return this.#observers > 0;
  }
  /** First load only: 'quiet' until the skeleton delay has passed, then 'shown'. */
  get loading(): 'quiet' | 'shown' | null {
    return this.data !== undefined || this.error ? null : this.slow ? 'shown' : 'quiet';
  }
  /** Fresh data from the last attempt. */
  get healthy(): boolean {
    return !this.stale && !this.fetching && this.error === null;
  }

  /** Whether the data may be offered as exact: the last request worked, nothing asks for a newer
   *  answer, and the connection did not drop since. A cached answer alone is never enough. */
  get certain(): boolean {
    return this.healthy && !this.doubted;
  }
  /** The connection dropped. */
  doubt(): void {
    this.#epoch += 1;
    this.#dropped = this.#epoch;
    this.doubted = true;
    this.stale = true;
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
    const asked = this.#epoch;
    this.#asked = asked;
    // A first load that starts over keeps its skeleton and its delay.
    if (this.data === undefined) this.#timer ??= setTimeout(() => (this.slow = true), SKELETON_DELAY_MS);
    else this.slow = false;
    try {
      const data = await this.load(abort.signal);
      if (this.#abort !== abort) return;
      this.data = data;
      this.error = null;
      this.stale = asked !== this.#epoch;
      this.doubted = asked < this.#dropped;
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
        else if (this.observed && this.data === undefined) this.ensure();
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

class QueryCache {
  readonly #byKey = new Map<string, Query<unknown>>();
  readonly #listeners = new Set<(q: Query<unknown>) => void>();
  readonly #leavers = new Set<() => void>();
  #pending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  get<T>({ key, tags, tagsOf = () => [], fetch, after }: QueryOptions<T>): Query<T> {
    const found = this.#byKey.get(key);
    // A key always belongs to one resource type, so the stored query has this T.
    if (found) return found as Query<T>;
    const query = new Query<T>(key, tags, tagsOf, fetch, (q) => this.#listeners.forEach((fn) => fn(q as Query<unknown>)), () => this.#leavers.forEach((fn) => fn()));
    if (after?.data !== undefined) {
      query.data = after.data;
      query.updatedAt = after.updatedAt;
    }
    this.#byKey.set(key, query as Query<unknown>);
    return query;
  }

  /** Starts loading before navigation, e.g. on pointerdown. */
  prefetch<T>(options: QueryOptions<T>): void {
    this.get(options).ensure();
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
      this.#refreshWhere((q) => q.tagged(hit));
    }, 40);
  }
  /** The connection dropped. This only marks: nothing is read before it is back. */
  doubtAll(): void {
    for (const q of this.#byKey.values()) q.doubt();
  }
  invalidateAll(): void {
    this.#refreshWhere(() => true);
  }
  #refreshWhere(match: (q: Query<unknown>) => boolean): void {
    for (const q of this.#byKey.values()) {
      if (!match(q)) continue;
      q.outdate();
      if (q.observed) void q.refresh();
    }
  }

  /** Forgets one answer, so that the next one who asks gets a new one and never the old. */
  forget(key: string): void {
    this.#byKey.get(key)?.dispose();
    this.#byKey.delete(key);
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
