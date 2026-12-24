import { ApiError } from './api.ts';
import type { ApiContext } from './api.ts';
import { client } from './client.ts';
import { forgetTexts } from './preview.ts';
import { queries } from './query.svelte.ts';
import { snapshots } from './snapshots.ts';

const STORAGE_KEY = 'deliver.token';

/**
 * The access token lives in sessionStorage: it survives a reload and ends with the tab. Any 401
 * clears it. Switching project does not touch it.
 */
class Session implements ApiContext {
  #token = $state<string | null>(sessionStorage.getItem(STORAGE_KEY));
  /** The server refused us. Show the sign-in form. */
  locked = $state(false);
  message = $state('');
  #trying = false;

  token = (): string | null => this.#token;
  get signedIn(): boolean {
    return this.#token !== null;
  }

  onUnauthorized = (usedToken: string | null): void => {
    if (this.#trying || usedToken !== this.#token) return;
    this.#end(this.#token ? 'Your session ended. Enter the access token to continue.' : '');
  };

  /** Checks the token against the server before keeping it. */
  async signIn(token: string): Promise<ApiError | null> {
    const before = this.#token;
    this.#trying = true;
    this.#token = token;
    try {
      await client.api.listProjects();
      sessionStorage.setItem(STORAGE_KEY, token);
      this.message = '';
      this.locked = false;
      queries.invalidateAll();
      return null;
    } catch (e) {
      this.#token = before;
      return e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR', String(e), 500);
    } finally {
      this.#trying = false;
    }
  }
  signOut(): void {
    this.#end('You signed out.');
  }
  #end(message: string): void {
    sessionStorage.removeItem(STORAGE_KEY);
    this.#token = null;
    this.message = message;
    this.locked = true;
    queries.clear();
    forgetTexts();
    void snapshots.clear();
  }
}
export const session = new Session();
