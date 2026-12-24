import { start } from './start.ts';
import { forgetOldUi } from './lib/old-ui.ts';
import { createServerApi } from './lib/server.ts';
import { session } from './lib/session.svelte.ts';
import { updates } from './lib/updates.svelte.ts';

start(createServerApi(session));
updates.start();
forgetOldUi();
