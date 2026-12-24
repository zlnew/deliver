import type { DeliverEvent } from './types.ts';
import { client } from './client.ts';
import { queries } from './query.svelte.ts';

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
  lastEventId = $state<string | null>(null);

  #slug: string | null = null;
  #close: (() => void) | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #stall: ReturnType<typeof setTimeout> | undefined;
  #attempt = 0;
  #dropped = false;

  readonly status: ConnectionStatus = $derived(
    this.#streamOpen && this.#verified ? 'Live' : this.#gaveUp ? 'Offline' : this.#failed ? 'Reconnecting' : 'Syncing',
  );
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
    this.#dropped = false;
    this.lastEventId = null;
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
    this.#close = client.api.openEvents(slug, this.lastEventId, {
      onOpen: () => {
        this.#streamOpen = true;
        this.#failed = false;
        this.#gaveUp = false;
        this.#attempt = 0;
        this.#touch();
        // First connect: the first reads are already running. After a drop: read everything again.
        if (this.#dropped) queries.invalidateAll();
        this.#dropped = false;
        this.#verify();
      },
      onEvent: (event) => {
        this.#touch();
        // Ids only grow. An equal or smaller id is a replayed duplicate.
        if (this.lastEventId && event.event_id <= this.lastEventId) return;
        this.lastEventId = event.event_id;
        queries.invalidate(...tagsFor(event));
      },
      onKeepalive: () => this.#touch(),
      onClose: () => this.#drop(),
    });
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
    this.#failed = true;
    this.#gaveUp = this.#attempt > 0 || !navigator.onLine;
    this.#dropped = true;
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
