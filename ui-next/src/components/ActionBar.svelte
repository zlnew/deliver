<script lang="ts">
  import type { Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import { ms } from '../lib/motion.ts';
  /** The main action of a page, at the bottom edge where a thumb reaches it. Last child of the
   *  page, so at the end of the scroll it sits after the content and covers nothing. */
  let { label, children }: { label: string; children: Snippet } = $props();
</script>

<section class="action-bar" aria-label={label} transition:slide={{ duration: ms('base') }}><div>{@render children()}</div></section>

<style>
  section { position: sticky; bottom: 0; z-index: 1; border: 1px solid var(--rim); border-radius: 12px; background: var(--dock); box-shadow: var(--sheen), 0 12px 36px #0009; -webkit-backdrop-filter: var(--frost); backdrop-filter: var(--frost); }
  div { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--sp2); padding: var(--sp2) var(--sp3); }
  @container app (max-width: 18rem) { div > :global(p:not([data-why])) { display: none; } div > :global(button) { flex: 1 1 auto; } }
  /* On a phone or tablet it closes off the page from edge to edge, like the bar below it. */
  @media (max-width: 1023px) {
    section { margin-top: auto; margin-inline: calc(-1 * var(--pad)); margin-bottom: calc(-1 * var(--sp5)); border-width: 1px 0 0; border-radius: 0; }
    div { padding-inline: var(--pad); }
  }
  div > :global(p) { margin-right: auto; }
  div > :global(button) { overflow-wrap: normal; }
</style>
