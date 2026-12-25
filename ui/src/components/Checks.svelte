<script lang="ts">
  import type { TaskRow } from '../lib/types.ts';
  import { CHECK_LIGHT, missing } from '../lib/words.ts';
  import Light from './Light.svelte';
  import Marked from './Marked.svelte';
  import Result from './Result.svelte';
  /** The checks of a task: what each one asks, how it is, and why. */
  let { task: t, small = false, yes = null }: { task: TaskRow; small?: boolean; /** Who said yes, when that is known. */ yes?: string | null } = $props();
  const KIND = { PROOF: 'Proof', HUMAN: 'Your eyes' };
</script>

<ul class={{ small }}>
  {#each t.checks as c (c.ac_key)}
    {const light = $derived(CHECK_LIGHT[c.status])}
    <li>
      <i class={['ball', light]}></i>
      <div><p class="ask"><Marked text={c.description} />{#if !small}{' '}<small class="kind">{KIND[c.kind]}</small>{/if}</p>
        <small>{#if c.result}<Result result={c.result} hash={small ? null : t.artifact_hash} />{:else if c.status === 'PASSED'}{#if yes}A yes from <Marked text={yes} />{:else}Somebody looked and said yes{/if}{:else if t.state === 'OPEN' || t.state === 'NEEDS_ATTENTION'}{missing(t, c)}{:else}It was never shown{/if}</small></div>
      <Light state={light} />
    </li>
  {/each}
</ul>

<style>
  li { display: grid; grid-template-columns: 12px minmax(0, 1fr) auto; gap: 2px 14px; padding: 9px 0; }
  .ball { margin-top: 7px; }
  .kind { white-space: nowrap; }
  .kind::before { content: "· "; }
  .small { padding: 0 12px 10px 72px; }
  .small li { padding: 4px 0; font-size: .9375rem; }
  @media (max-width: 899px) { .small { padding-left: 24px; } }
</style>
