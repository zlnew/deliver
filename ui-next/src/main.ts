import { mount } from 'svelte';
import './styles/tokens.css';
import './styles/base.css';
import App from './App.svelte';
import { client } from './lib/client.ts';
import { router } from './lib/router.svelte.ts';
import { session } from './lib/session.svelte.ts';

// The only line that knows about the mock. A real build installs a fetch client here. The mock is
// a separate chunk, so its bytes are not counted in the app shell.
const { DEMO_TOKEN, startMock } = await import('./mock/index.ts');
client.install(startMock(session, () => router.route.slug), DEMO_TOKEN);

const target = document.getElementById('app');
if (!target) throw new Error('#app is missing from index.html');
target.replaceChildren();
mount(App, { target });
