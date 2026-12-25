<script lang="ts">
  import type { Part } from '../lib/diff.ts';
  import Marked from './Marked.svelte';
  /** A text with what is new and what is gone. Screen readers hear it too. */
  let { parts }: { parts: Part[] } = $props();
</script>

{#each parts as { text, kind }, i (i)}{#if kind === 'new'}<ins><span class="sr">{'new: '}</span><Marked {text} /></ins>{:else if kind === 'gone'}<del><span class="sr">{'gone: '}</span><Marked {text} /></del>{:else}<Marked {text} />{/if}{/each}

<style>
  ins { text-decoration: underline; text-decoration-color: rgba(165, 223, 193, .5); text-underline-offset: 4px; color: #a5dfc1; background: rgba(76, 184, 130, .14); border-radius: 3px; }
  del { color: #e0938c; background: rgba(217, 107, 98, .12); border-radius: 3px; }
</style>
