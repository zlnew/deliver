<script lang="ts">
  import { keyLabel } from '../lib/copy.ts';
  /** A number such as TASK-002, never without the words that say what it is. */
  let { code }: { code: string } = $props();
  const words = $derived(keyLabel(code).split(' '));
</script>

<small class="key" data-key><span>{words[0]}<span class="n">{` ${words.slice(1).join(' ')}`}</span></span> {code}</small>

<style>
  .key { white-space: nowrap; }
  span { font-family: var(--sans); }
  @container app (max-width: 18rem) { .key { white-space: normal; } }
</style>
