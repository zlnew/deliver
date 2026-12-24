import { start } from './start.ts';
import { createServerApi } from './lib/server.ts';
import { session } from './lib/session.svelte.ts';

start(createServerApi(session));
