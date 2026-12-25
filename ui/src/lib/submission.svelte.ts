import { ApiError } from './api.ts';
import type { WriteOptions } from './api.ts';
import { connection } from './connection.svelte.ts';
import { updates } from './updates.svelte.ts';

function newIdempotencyKey(): string {
  // crypto.randomUUID needs a secure context; a phone on plain LAN http does not have one.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `web-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** One write from one dialog. Keeps its idempotency key while the outcome is unknown, so a retry can
 *  never apply the change twice. The key is only in this page, so a new version of the page waits until
 *  the outcome is known or somebody gives up. */
export class Submission {
  busy = $state(false);
  error = $state.raw<ApiError | null>(null);
  #key: string | null = null;
  #release: (() => void) | null = null;

  async send<T>(call: (o: WriteOptions) => Promise<T>): Promise<T | undefined> {
    if (this.busy || !connection.canWrite) return undefined;
    this.busy = true;
    this.error = null;
    this.#key ??= newIdempotencyKey();
    this.#release ??= updates.hold();
    try {
      const result = await call({ idempotencyKey: this.#key });
      this.giveUp();
      return result;
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR', String(e), 500);
      if (error.code !== 'UNKNOWN_OUTCOME') this.giveUp();
      this.error = error;
      return undefined;
    } finally {
      this.busy = false;
    }
  }
  /** Forgets the write: nobody will send it again. */
  giveUp(): void {
    this.#key = null;
    this.error = null;
    this.#release?.();
    this.#release = null;
  }
}
