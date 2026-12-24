import { mount } from 'svelte';
import type { Api, ApiContext } from '../lib/api.ts';
import { createMockApi } from './api.ts';
import { Controls } from './controls.svelte.ts';
import DevPanel from './DevPanel.svelte';
import { seed } from './seed.ts';
import type { Store } from './store.ts';

declare global {
  interface Window {
    /** For the tests and the screenshot script only. */
    mock: { controls: Controls; store: Store };
  }
}

/** What "Open the demo" signs in with. Any text except `expired` works. */
export const DEMO_TOKEN = 'demo';

/** Builds the simulated server and its dev panel. The app only sees the Api it returns. */
export function startMock(context: ApiContext, currentSlug: () => string | null): Api {
  const controls = new Controls();
  const store = seed(controls.scenario === 'failing' ? 'normal' : controls.scenario);
  window.mock = { controls, store };
  const host = document.createElement('div');
  document.body.append(host);
  mount(DevPanel, { target: host, props: { controls, store, currentSlug } });
  return createMockApi(store, controls, context);
}
