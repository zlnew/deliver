import { start } from '../start.ts';
import { router } from '../lib/router.svelte.ts';
import { session } from '../lib/session.svelte.ts';
import DemoBadge from './DemoBadge.svelte';
import DemoDoor from './DemoDoor.svelte';
import DemoNote from './DemoNote.svelte';
import DemoSlotBadge from './DemoSlotBadge.svelte';
import { startMock } from './index.ts';

/** The entry of `npm run dev` and of the tests. Nothing in the real build imports this folder. */
start(startMock(session, () => router.route.slug), { Badge: DemoBadge, SlotBadge: DemoSlotBadge, Note: DemoNote, Door: DemoDoor });
