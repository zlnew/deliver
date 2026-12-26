<script lang="ts" module>
  import type { TaskRow } from '../lib/types.ts';
  import { passed } from '../lib/words.ts';
  import { phase } from './Sigil.svelte';

  export type Glow = 'dark' | 'lit' | 'eclipsed' | 'eyes' | 'over';
  /** How a task is lit. */
  export function glowOf(t: Pick<TaskRow, 'state' | 'checks' | 'needs_new_work'>): Glow {
    if (t.state === 'CANCELED' || t.state === 'REJECTED') return 'over';
    if (t.state === 'DELIVERED') return passed(t) === t.checks.length ? 'lit' : 'dark';
    if (t.state === 'NEEDS_ATTENTION') return 'eyes';
    return !t.needs_new_work && t.checks.some((c) => c.status === 'FAILED') ? 'eclipsed' : 'dark';
  }
</script>

<script lang="ts">
  /** The sign of a task: a small satellite, always the same one. Only its light changes, and it says the
   *  same as on a planet. When only the owner's yes is missing, the first edge of light is there. The words beside it say the rest. */
  let { task: t, glow, size = 48 }: { task?: Pick<TaskRow, 'state' | 'checks' | 'needs_new_work'>; /** Without a task. */ glow?: Glow; size?: number } = $props();
  const now = $derived(t ? glowOf(t) : (glow ?? 'dark'));
</script>

<svg class={now} width={size} height={size} viewBox="-2 2 46 46" aria-hidden="true"><path d="M21 13L4 18M22 19L8 32M25 23L20 40M31 23L36 38" /><circle class="ball" cx="28" cy="16" r="7.500" />{#if now === 'eyes'}<path class="edge" transform="translate(28 16) rotate(-42)" d={phase(0.34, 7.5)} />{/if}</svg>

<style>
  svg { flex: none; display: block; fill: none; stroke: #a49f94; stroke-width: 1.7; stroke-linecap: round; }
  .ball { fill: #0d0d0b; }
  .lit { stroke: var(--lit); }
  .lit .ball { fill: var(--lit); }
  .eyes { stroke: var(--lit); }
  .edge { fill: var(--lit); stroke: none; }
  .eclipsed .ball { fill: #060605; stroke: var(--red); stroke-width: 2.4; }
  .over { opacity: .4; }
</style>
