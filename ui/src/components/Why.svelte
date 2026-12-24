<script lang="ts">
  import { notice } from '../lib/notice.svelte.ts';
  /** Says next to a button why the connection switched it off. Beside other content its line is
   *  always reserved. `float` lies on the edge of a bar instead, so the bar keeps its height. */
  let { float = false }: { float?: boolean } = $props();
</script>

{#if float}
  {#if notice.why}<p class="why float" data-why>{notice.why}</p>{/if}
{:else}
  <p class="why" data-why>{notice.why}</p>
{/if}

<style>
  .why { font-size: var(--s13); line-height: 1.5; color: var(--gold); min-height: 1lh; }
  .float { position: absolute; right: 0; bottom: 100%; left: 0; padding: var(--sp1) var(--sp4); text-align: right; background: #1d1d1a; border-top: 1px solid var(--rim); }
</style>
