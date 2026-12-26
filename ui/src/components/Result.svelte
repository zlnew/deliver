<script lang="ts">
  import type { Check } from '../lib/types.ts';
  import { short } from '../lib/words.ts';
  import Marked from './Marked.svelte';
  import Seen from './Seen.svelte';
  /** One result: what it says, who sent it, and for which version. NovaLit shows it when that is the name
   *  that did the work. It does not forbid it. */
  let { slug, check, hash }: { slug: string; check: Check; hash: string | null } = $props();
  const result = $derived(check.result!);
  let open = $state(false);
  const name = $derived(!result.light ? 'Only words' : check.status === 'PASSED' ? 'See the light' : 'See the shadow');
</script>

{#if result.summary}<Marked text={result.summary} />{' '}{/if}Signal from <Marked text={result.attestor} />{#if result.by_worker}, <b>the same name that did the work</b>{/if}{#if hash}, launch <span class="mono">{short(hash)}</span>{/if}{' '}<button class={['look', { words: !result.light }]} aria-label="{name}: {check.description}" onclick={() => (open = true)}>{name}</button>{#if open}<Seen {slug} {check} {hash} onclose={() => (open = false)} />{/if}

<style>
  b { color: var(--ink); }
  /* As high as a finger needs, without moving the lines around it. */
  .look { min-height: 44px; margin-block: -6px; padding: 0; border: 0; background: none; box-shadow: none; color: var(--gold); font: inherit; text-decoration: underline; text-underline-offset: 4px; }
  .look.words { color: var(--dim); }
</style>
