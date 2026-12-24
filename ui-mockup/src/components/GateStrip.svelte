<script lang="ts">
  import { GATE_LONG, GATE_SHORT, KINDS, KIND_LABEL, KIND_SHORT, tone } from '../lib/copy.ts';
  import { progress } from '../lib/domain.ts';
  import type { Gates } from '../lib/types.ts';

  /** The four kinds of check. `micro` is for list rows: colour bars plus a count in words. */
  let { gates, micro = false }: { gates: Gates; micro?: boolean } = $props();
  const description = $derived(KINDS.map((k) => `${KIND_LABEL[k]}: ${GATE_LONG[gates[k]]}`).join(', '));
  const done = $derived(progress(gates));
  /** "0 of 3 checks passed" would read like a failure while nothing has run yet. */
  const untouched = $derived(KINDS.every((k) => ['NONE', 'WAIT', 'SIGN'].includes(gates[k])));
  const count = $derived(untouched ? 'No results yet' : `${done.passed} of ${done.needed} checks passed`);
</script>

{#if micro}
  <span class="micro" role="img" aria-label={count} title={description}>
    <span class="bars">{#each KINDS as kind (kind)}<i class={tone(gates[kind])}></i>{/each}</span>
    <span class="count">{count}</span>
  </span>
{:else}
  <ul class="strip">
    {#each KINDS as kind (kind)}
      <li class={tone(gates[kind])} title="{KIND_LABEL[kind]}: {GATE_LONG[gates[kind]]}"><b>{KIND_SHORT[kind]}</b><span>{GATE_SHORT[gates[kind]]}</span></li>
    {/each}
  </ul>
{/if}

<style>
  .strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 4rem), 1fr)); gap: var(--sp2); }
  li { display: grid; align-content: start; border-top: 3px solid currentColor; padding-top: var(--sp1); font-size: var(--s12); overflow-wrap: normal; transition: color var(--t-slow); }
  b { color: var(--ink); }
  .micro { display: flex; align-items: center; gap: var(--sp2); overflow-wrap: normal; font-size: var(--s12); color: var(--dim); }
  .bars { display: grid; grid-template-columns: repeat(4, 10px); gap: 2px; flex: none; }
  i { height: 3px; border-radius: 1px; background: currentColor; transition: color var(--t-slow); }
  i.dim { color: #55524b; }
  /* A phone: the number and the count still share one line. */
  @container app (max-width: 27rem) { .micro { gap: var(--sp1); } .bars { grid-template-columns: repeat(4, 7px); } }
</style>
