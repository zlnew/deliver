import { mount } from 'svelte';
import { ApiError } from '../lib/api.ts';
import type { Api, ApiContext, ErrorCode } from '../lib/api.ts';
import { createMockApi } from './api.ts';
import { Controls } from './controls.svelte.ts';
import DevPanel from './DevPanel.svelte';
import { seed } from './seed.ts';
import type { Store } from './store.ts';
import { updates } from '../lib/updates.svelte.ts';

declare global {
  interface Window {
    /** For the tests and the screenshot script only. */
    mock: { controls: Controls; store: Store; refusal: (code: ErrorCode, status: number) => ApiError; updates: typeof updates };
  }
}

/** What "Open the demo" signs in with. Any text except `expired` works. */
export const DEMO_TOKEN = 'demo';

/** Builds the simulated server and its dev panel. The app only sees the Api it returns. */
export function startMock(context: ApiContext, currentSlug: () => string | null): Api {
  const controls = new Controls();
  const store = seed(controls.scenario === 'failing' ? 'normal' : controls.scenario);
  window.mock = { controls, store, updates, refusal: (code, status) => new ApiError(code, 'The server refused this.', status) };
  const host = document.createElement('div');
  document.body.append(host);
  mount(DevPanel, { target: host, props: { controls, store, currentSlug } });
  return createMockApi(store, controls, context);
}
