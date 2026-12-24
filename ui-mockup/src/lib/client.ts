import type { Api } from './api.ts';

/** Holds the one Api instance. `main.ts` installs it before anything renders. */
class Client {
  #api: Api | null = null;
  /** Token for "Open the demo". Null on a real server, and then the button does not exist. */
  demoToken: string | null = null;
  install(api: Api, demoToken: string | null = null): void {
    this.#api = api;
    this.demoToken = demoToken;
  }
  get api(): Api {
    if (!this.#api) throw new Error('client.install() was not called');
    return this.#api;
  }
}
export const client = new Client();
