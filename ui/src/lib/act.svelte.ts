import { onDestroy } from 'svelte';
import { ApiError } from './api.ts';
import type { WriteOptions } from './api.ts';
import { connection } from './connection.svelte.ts';
import { queries } from './query.svelte.ts';
import type { AnyQuery } from './query.svelte.ts';
import { Submission } from './submission.svelte.ts';
import { say } from './ui.svelte.ts';

/** What the owner does on one page: one thing at a time, and never the same thing twice. */
export class Act {
  readonly #write = new Submission();
  #again: (() => Promise<boolean>) | null = null;
  #left = false;

  get busy(): boolean {
    return this.#write.busy;
  }
  /** Why the last one did not work. */
  get error() {
    return this.#write.error;
  }
  /** It was sent, and nobody knows if it was saved. Until that is settled nothing else is sent. */
  get unknown(): boolean {
    return this.error?.code === 'UNKNOWN_OUTCOME';
  }
  get ready(): boolean {
    return connection.canWrite && !this.busy && !this.unknown;
  }
  /** `check` runs right before the write and throws when what was read is no longer what is there.
   *  `done` returns the words that say what happened. True when it worked. */
  async run<T>(call: (o: WriteOptions) => Promise<T>, done: (result: T) => string, check?: () => Promise<void>): Promise<boolean> {
    // Sent again it needs no check: the server knows by its key if it was saved already.
    this.#again = () => this.run(call, done);
    const result = await this.#write.send(async (o) => {
      await check?.();
      return call(o);
    });
    if (this.#left) this.#write.giveUp();
    // What is there now, also when it was refused.
    queries.invalidateAll();
    if (result === undefined) return false;
    const words = done(result);
    if (words) say(words);
    return true;
  }
  /** Sends the same thing with the same key. */
  again(): Promise<boolean> {
    return this.#again?.() ?? Promise.resolve(false);
  }
  forget(): void {
    this.#write.giveUp();
  }
  leave(): void {
    this.#left = true;
    if (!this.busy) this.forget();
  }
}
export function useAct(): Act {
  const act = new Act();
  onDestroy(() => act.leave());
  return act;
}

/** What somebody has read. When it is another thing now, nothing may be decided about it before they
 *  have looked again. */
export class Seen {
  #was = $state<string | null>(null);
  readonly #now: () => string | null;
  constructor(query: () => AnyQuery | null, now: () => string | null) {
    this.#now = now;
    $effect(() => {
      if (this.#was === null && query()?.healthy) this.#was = now();
    });
  }
  get changed(): boolean {
    return this.#was !== null && this.#was !== this.#now();
  }
  get ready(): boolean {
    return this.#was !== null && !this.changed;
  }
  /** Begins again with what is there next. */
  again(): void {
    this.#was = null;
  }
}
export const movedOn = (what: string): ApiError => new ApiError('CONFLICT', `${what} changed while you were reading. Look at it again.`, 409);
