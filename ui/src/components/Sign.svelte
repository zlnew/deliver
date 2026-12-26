<script lang="ts" module>
  import type { TaskRow } from '../lib/types.ts';
  import { asking, passed } from '../lib/words.ts';
  import { LIT, craft } from '../lib/shapes.ts';
  import type { Glow } from '../lib/shapes.ts';

  /** How a task is lit. */
  export function glowOf(t: Pick<TaskRow, 'state' | 'checks' | 'needs_new_work' | 'questions'>): Glow {
    if (t.state === 'CANCELED' || t.state === 'REJECTED') return 'over';
    if (t.state === 'DELIVERED') return passed(t) === t.checks.length ? 'lit' : 'dark';
    if (t.state === 'NEEDS_ATTENTION' || asking(t)) return 'eyes';
    return !t.needs_new_work && t.checks.some((c) => c.status === 'FAILED') ? 'eclipsed' : 'dark';
  }
</script>

<script lang="ts">
  import Drawing from './Drawing.svelte';
  /** The sign of a task: a small satellite, always the same one. Only its light changes, and it says the
   *  same as on a planet. When only the owner's yes is missing, the first edge of light is there. The words beside it say the rest. */
  let { task: t, glow, size = 48 }: { task?: Parameters<typeof glowOf>[0]; /** Without a task. */ glow?: Glow; size?: number } = $props();
  const now = $derived(t ? glowOf(t) : (glow ?? 'dark'));
</script>

<Drawing shapes={craft(now, 'M21 13L4 18M22 19L8 32M25 23L20 40M31 23L36 38', [28, 16, 7.5], [1.7, 2.4], LIT)} box="-2 2 46 46" {size} faint={now === 'over'} />
