import { BEGINNING } from './api.ts';
import type { ApiError, Position } from './api.ts';
import type { DeliverEvent } from './types.ts';
import { client } from './client.ts';
import { queries } from './query.svelte.ts';
import type { Query } from './query.svelte.ts';

export type ConnectionStatus = 'Syncing' | 'Live' | 'Reconnecting' | 'Offline';
/** The server sends a keepalive every 15 s. Three missed ones mean the stream is dead. */
const STALL_MS = 45_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** Which cached resources an event makes stale. */
function tagsFor(event: DeliverEvent): string[] {
  const task = event.payload['task_key'];
  const own = [event.entity_key, ...(typeof task === 'string' ? [task] : [])];
  const [area] = event.type.split('.');
  const lists: Record<string, string[]> = {
    task: ['tasks', 'project'], attestation: ['tasks', 'attention'], attention: ['attention', 'project', 'tasks'],
    grant: ['grants', 'project', 'outbox'], spec: ['specs', 'project'], ref: ['refs'], webhook: ['webhooks', 'outbox'], project: ['project'],
  };
  return ['events', ...own, ...(lists[area ?? ''] ?? [])];
}

/**
 * The live stream for one project. Live means two things at once: the stream is open, and every
 * visible resource was answered again after it opened. Writes are allowed only then.
 */
class Connection {
  #streamOpen = $state(false);
  #verified = $state(false);
  #failed = $state(false);
  /** The first new try failed too. Until then a drop is only a hiccup. */
  #gaveUp = $state(false);
  /** Oldest time of a visible resource whose last refresh failed on the server. 0 when all are fresh. */
  staleSince = $state(0);
  lastSynced = $state(0);
  /** Events after this one are still needed. Null while nobody knows. Only an event that was applied
   *  moves it. */
  #position: Position | null = null;
  /** "From now" is asked for once. After that it could hide what happened in between. */
  #started = false;

  #slug: string | null = null;
  #close: (() => void) | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #stall: ReturnType<typeof setTimeout> | undefined;
  #attempt = 0;

  readonly status: ConnectionStatus = $derived(
    this.#streamOpen && this.#verified ? 'Live' : this.#gaveUp ? 'Offline' : this.#failed ? 'Reconnecting' : 'Syncing',
  );
  /** Nothing tells about changes now. */
  get lost(): boolean {
    return this.#failed;
  }
  get canWrite(): boolean {
    return this.status === 'Live';
  }

  constructor() {
    queries.onSettled((q) => {
      if (q.error?.code === 'NETWORK') this.#drop();
      else this.#verify();
      const old = queries.active().filter((x) => x.data !== undefined && x.error !== null && x.error.code !== 'NETWORK');
      this.staleSince = old.length ? Math.min(...old.map((x) => x.updatedAt)) : 0;
    });
  }

  /** Returns the matching disconnect, so an effect can own the lifetime. */
  connect(slug: string): () => void {
    this.#slug = slug;
    this.#attempt = 0;
    this.#position = null;
    this.#started = false;
    this.lastSynced = 0;
    this.staleSince = 0;
    this.#failed = false;
    this.#gaveUp = false;
    this.#open();
    return () => {
      this.#slug = null;
      this.#teardown();
    };
  }
  retry(): void {
    this.#attempt = 0;
    this.#gaveUp = false;
    this.#open();
  }
  /** Reads again what could not be refreshed. */
  refresh(): void {
    for (const q of queries.active()) if (q.error) void q.refresh();
  }

  #open(): void {
    const slug = this.#slug;
    this.#teardown();
    if (!slug) return;
    this.#touch();
    if (this.#position !== null || !this.#started) this.#listen(slug, false);
    else this.#locate(slug);
  }
  /** The stream was lost before anybody knew where it began. The newest event of the history says
   *  where to go on. */
  #locate(slug: string): void {
    const abort = new AbortController();
    this.#close = () => abort.abort();
    client.api.listEvents(slug, { order: 'desc', limit: 1, signal: abort.signal }).then(({ items }) => {
      if (abort.signal.aborted) return;
      this.#position = items[0]?.event_id ?? BEGINNING;
      this.#listen(slug, true);
    }, () => {
      if (!abort.signal.aborted) this.#drop();
    });
  }
  /** `located`: the position was read a moment ago. */
  #listen(slug: string, located: boolean): void {
    this.#started = true;
    this.#close = client.api.openEvents(slug, this.#position, {
      onOpen: (position) => {
        this.#position = position;
        this.#streamOpen = true;
        this.#failed = false;
        this.#gaveUp = false;
        this.#attempt = 0;
        this.#touch();
        // What was read before this moment may miss a change that no event will tell.
        queries.invalidateAll();
        this.#verify();
      },
      onEvent: (event) => {
        this.#touch();
        // Ids only grow. An equal or smaller id is a replayed duplicate.
        if (this.#position && event.event_id <= this.#position) return;
        queries.invalidate(...tagsFor(event));
        this.#position = event.event_id;
      },
      onKeepalive: () => this.#touch(),
      onClose: (error) => this.#lost(error, located),
    });
  }
  #lost(error: ApiError, located: boolean): void {
    // The server does not know this position, for example after a restored backup.
    if (error.code === 'VALIDATION_ERROR') {
      this.#position = null;
      if (!located) {
        this.#open();
        return;
      }
    }
    this.#drop();
  }
  #touch(): void {
    clearTimeout(this.#stall);
    this.#stall = setTimeout(() => this.#drop(), STALL_MS);
    if (this.#verified) this.lastSynced = Date.now();
  }
  #verify(): void {
    if (!this.#streamOpen) return;
    const active = queries.active();
    if (!this.#verified) {
      // An answer that says no is an answer too: the page itself explains it.
      if (!active.length || !active.every((q) => q.healthy || (!q.fetching && q.error && q.error.code !== 'NETWORK'))) return;
      this.#verified = true;
    }
    this.lastSynced = Date.now();
  }
  #drop(): void {
    if (!this.#slug || (this.#failed && !this.#close)) return;
    this.#teardown();
    if (!this.#failed) queries.doubtAll();
    this.#failed = true;
    this.#gaveUp = this.#attempt > 0 || !navigator.onLine;
    const wait = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)];
    this.#attempt += 1;
    this.#retry = setTimeout(() => this.#open(), wait);
  }
  #teardown(): void {
    clearTimeout(this.#retry);
    clearTimeout(this.#stall);
    this.#close?.();
    this.#close = null;
    this.#streamOpen = false;
    this.#verified = false;
  }
}
export const connection = new Connection();

/** Whether text may be offered as the exact one: the last read worked, and the connection did not
 *  drop since. Otherwise it would come from memory. */
export const isCertain = (query: Pick<Query<unknown>, 'error' | 'healthy' | 'doubted'> | null): boolean =>
  query != null && !query.error && (connection.canWrite || (query.healthy && !query.doubted));
