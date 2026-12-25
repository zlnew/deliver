import { mount } from 'svelte';
import type { Api, ApiContext } from '../lib/api.ts';
import { createMockApi } from './api.ts';
import { Controls } from './controls.svelte.ts';
import DevPanel from './DevPanel.svelte';
import { Store } from './store.ts';
import { queries } from '../lib/query.svelte.ts';
import { Submission } from '../lib/submission.svelte.ts';
import { updates } from '../lib/updates.svelte.ts';

declare global {
  interface Window {
    /** For the tests and the screenshot script only. */
    mock: { controls: Controls; store: Store; api: Api; updates: typeof updates; queries: typeof queries; Submission: typeof Submission };
  }
}

/** What "Open the demo" signs in with. Any text except `expired` works. */
export const DEMO_TOKEN = 'demo';

/** Builds the simulated server and its dev panel. The app only sees the Api it returns. */
export function startMock(context: ApiContext, currentSlug: () => string | null): Api {
  const controls = new Controls();
  const store = new Store(controls.scenario);
  const api = createMockApi(store, controls, context);
  window.mock = { controls, store, api, updates, queries, Submission };
  const host = document.createElement('div');
  document.body.append(host);
  mount(DevPanel, { target: host, props: { controls, store, currentSlug } });
  return api;
}
