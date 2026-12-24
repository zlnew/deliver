<script lang="ts" module>
  /** Scroll position per page, so going back lands where you were. */
  const positions = new Map<string, number>();
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import type { Snippet } from 'svelte';

  /** One scrolling page inside <main>. Pages stack in one grid cell, so an old page can fade out
   *  while the new one arrives, and neither changes the other's scroll or height. */
  let { name, covered = false, children }: { name: string; covered?: boolean; children: Snippet } = $props();
  let pane: HTMLDivElement;

  onMount(() => {
    pane.scrollTop = positions.get(name) ?? 0;
  });
</script>

<div bind:this={pane} class={['pane', { covered }]} inert={covered} data-pane={name} onscroll={() => positions.set(name, pane.scrollTop)}>
  <div class="wrap">{@render children()}</div>
</div>

<style>
  .pane {
    /* Holds its screen-reader-only text too, which would stretch the whole app otherwise. */
    position: relative; grid-area: 1 / 1; height: 100%; container-type: size; overflow: auto; overscroll-behavior: contain; scroll-padding: 12px;
    transition: opacity var(--t-fast);
  }
  /* A focused row must not end up behind the bar at the bottom. */
  .pane:has(:global(.action-bar)), .pane:has(:global(.ticket > footer)) { scroll-padding-bottom: 6rem; }
  /* A mouse has a real scrollbar; reserve its space so pages of different length line up. */
  @media (pointer: fine) { .pane { scrollbar-gutter: stable; scrollbar-width: thin; scrollbar-color: #34342e transparent; } }
  /* Only covering waits for the fade. Uncovering is visible at once, or its row could not take focus. */
  .covered { opacity: 0; visibility: hidden; transition: opacity var(--t-fast), visibility 0s var(--t-fast); }
  .wrap { max-width: 1240px; margin: auto; padding: var(--sp2) var(--pad) var(--sp5); display: grid; gap: var(--sp4); grid-template-columns: minmax(0, 1fr); }
  /* A page with an action bar fills the screen, so the bar is at the bottom however short the list. */
  @media (max-width: 1023px) { .wrap:has(:global(.action-bar)) { display: flex; flex-direction: column; min-height: 100%; } }
  @media (min-width: 768px) { .wrap { padding-top: var(--sp4); } }
  @media (min-width: 1024px) { .wrap { padding: var(--sp5); gap: var(--sp4); } }
</style>
