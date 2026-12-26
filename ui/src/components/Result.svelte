<script lang="ts">
  import type { Check } from '../lib/types.ts';
  import { short } from '../lib/words.ts';
  import Marked from './Marked.svelte';
  import Place from './Place.svelte';
  /** One result: what it says, who sent it, and for which version. NovaLit shows it when that is the name
   *  that did the work. It does not forbid it. */
  let { result, hash }: { result: NonNullable<Check['result']>; hash: string | null } = $props();
</script>

{#if result.summary}<Marked text={result.summary} />{' '}{/if}Signal from <Marked text={result.attestor} />{#if result.by_worker}, <b>the same name that did the work</b>{/if}{#if hash}, launch <span class="mono">{short(hash)}</span>{/if}{#if result.uri}, <Place uri={result.uri} />{/if}

<style>
  b { color: var(--ink); }
</style>
