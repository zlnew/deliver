import type { Component } from 'svelte';
import type { Api } from './api.ts';

/** Parts that a practice build adds to the app. The real build has none of them, and their words
 *  and code are not in it. */
export interface Extras {
  Badge: Component;
  /** The badge that rests in the place of the connection word on a phone. */
  SlotBadge: Component;
  Note: Component<{ where: 'connection' | 'help' | 'guide' }>;
  /** A second way in, above the token form. */
  Door: Component<{ busy: boolean; opening: boolean; problem: string; onenter: (token: string) => void }>;
}

/** Holds the one Api instance. The entry installs it before anything renders. */
class Client {
  #api: Api | null = null;
  extras: Extras | null = null;
  install(api: Api, extras: Extras | null = null): void {
    this.#api = api;
    this.extras = extras;
  }
  get api(): Api {
    if (!this.#api) throw new Error('client.install() was not called');
    return this.#api;
  }
}
export const client = new Client();
