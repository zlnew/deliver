<script lang="ts">
  import type { Snippet } from 'svelte';
  import Marked from './Marked.svelte';

  /** The top of every page: its title, and the one sentence that explains the main word. */
  let { title, lead, sky, path, about, children }: { title: string; lead?: string; /** Where this page belongs to. */ path?: Snippet; /** More under the title, in place of the lead. */ about?: Snippet; /** What the page is about, as a picture in the corner. */ sky?: Snippet; children?: Snippet } = $props();
</script>

<div class="top">
  {@render path?.()}
  <h1 class={{ long: title.length > 70 }} tabindex="-1"><Marked text={title} /></h1>
  {#if lead}<p class="lead">{lead}</p>{/if}
  {@render about?.()}
  {#if sky}<div class="corner">{@render sky()}</div>{/if}
</div>
{@render children?.()}

<style>
  .top { position: relative; display: grid; gap: 10px; justify-items: start; }
  .long { font-size: clamp(1.375rem, 1.25rem + .6vw, 1.75rem); max-width: 30em; text-wrap: pretty; }
  h1 { overflow-wrap: anywhere; }
  .top :global(.lead) { color: var(--dim); font-size: 1.0625rem; max-width: 52ch; }
  .corner { position: absolute; z-index: -1; right: 56px; top: 14px; translate: 50% -50%; }
  @media (max-width: 899px) { .top:has(.corner) > :global(.path) { max-width: calc(100% - 104px); min-height: 48px; align-content: center; } }
  /* The words never go through the picture. */
  @media (min-width: 900px) { .top:has(.corner) > :global(:not(.corner)) { max-width: min(100% - 290px, 52ch); } .top:has(.corner) > h1 { max-width: calc(100% - 290px); } .corner { right: 150px; top: 54px; } }
</style>
