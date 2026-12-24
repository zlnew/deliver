<script lang="ts">
  import Info from './Info.svelte';
  import type { Tone } from '../lib/copy.ts';
  /** What the four small bars on a row mean. Stands above every list that has them. */
  const MEANING: [Tone, string][] = [['ok', 'Passed'], ['gold', 'Waiting'], ['bad', 'Problem'], ['dim', 'Not needed']];
</script>

<div class="legend">
  <span class="sr">Colours of the check bars:</span>
  <ul>{#each MEANING as [tone, text] (text)}<li><i class={tone}></i>{text}</li>{/each}</ul>
  <Info id="bars" />
</div>

<style>
  .legend { display: flex; align-items: center; gap: var(--sp3); font-size: var(--s12); line-height: 1.5; color: var(--dim); }
  ul { display: flex; flex-wrap: wrap; gap: 0 var(--sp3); }
  li { display: flex; align-items: center; gap: 6px; overflow-wrap: normal; }
  i { width: 12px; height: 3px; border-radius: 1px; background: currentColor; }
  @container app (max-width: 27rem) { .legend { gap: var(--sp2); } ul { column-gap: var(--sp2); } li { gap: var(--sp1); } }
  i.dim { background: #55524b; }
</style>
