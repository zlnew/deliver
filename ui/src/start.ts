import { mount } from 'svelte';
import './styles/tokens.css';
import './styles/base.css';
import App from './App.svelte';
import { client } from './lib/client.ts';
import type { Extras } from './lib/client.ts';
import type { Api } from './lib/api.ts';

/** Both entries end here: `main.ts` with the real client, `mock/main.ts` with the simulated one. */
export function start(api: Api, extras: Extras | null = null): void {
  client.install(api, extras);
  const target = document.getElementById('app');
  if (!target) throw new Error('#app is missing from index.html');
  target.replaceChildren();
  mount(App, { target });
}
