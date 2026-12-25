<script lang="ts">
  import type { TaskRow } from '../lib/types.ts';
  import Hole from './Hole.svelte';
  /** The sign of a task: it needs you, a proof failed, it landed, it is over, or it is on its way. */
  let { task: t }: { task: Pick<TaskRow, 'state' | 'checks'> } = $props();
  const kind = $derived(t.state === 'DELIVERED' ? 'landed' : t.state === 'NEEDS_ATTENTION' ? 'asks' : t.state === 'OPEN' ? (t.checks.some((c) => c.status === 'FAILED') ? 'stuck' : 'later') : 'stopped');
</script>

{#if kind === 'landed'}<i><Hole radius={6.5} /></i>
{:else}
  <svg class={kind} viewBox="0 0 44 44" aria-hidden="true">
    {#if kind === 'asks' || kind === 'stuck'}<path d="M27 4Q23.200 22 17 40Q20.800 22 27 4Z" />{/if}
    <circle cx="22" cy="22" r="3.2" />
  </svg>
{/if}

<style>
  i { flex: none; display: grid; place-items: center; width: 44px; height: 44px; }
  svg { flex: none; display: block; width: 44px; height: 44px; }
  .asks, .stuck { background: radial-gradient(circle, rgba(255, 226, 160, .17), transparent 34%); }
  .asks { fill: #fff8e6; }
  .stuck { fill: var(--red); }
  .later { fill: none; stroke: var(--dim); stroke-width: 1.3; }
  .stopped { fill: none; stroke: var(--red); stroke-width: 1.3; }
</style>
