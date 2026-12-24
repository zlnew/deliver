import { ApiError } from './api.ts';
import type { WriteOptions } from './api.ts';
import { connection } from './connection.svelte.ts';

export function newIdempotencyKey(): string {
  // crypto.randomUUID needs a secure context; a phone on plain LAN http does not have one.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `web-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** One write from one dialog. Keeps its idempotency key while the outcome is unknown, so a retry
 *  can never apply the change twice. */
export class Submission {
  busy = $state(false);
  error = $state.raw<ApiError | null>(null);
  #key: string | null = null;

  get key(): string | null {
    return this.#key;
  }

  async send<T>(call: (o: WriteOptions) => Promise<T>): Promise<T | undefined> {
    if (this.busy || !connection.canWrite) return undefined;
    this.busy = true;
    this.error = null;
    this.#key ??= newIdempotencyKey();
    try {
      const result = await call({ idempotencyKey: this.#key });
      this.#key = null;
      return result;
    } catch (e) {
      this.error = e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR', String(e), 500);
      if (this.error.code !== 'UNKNOWN_OUTCOME') this.#key = null;
      return undefined;
    } finally {
      this.busy = false;
    }
  }
}
