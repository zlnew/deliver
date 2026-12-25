<script lang="ts">
  import type { Snippet } from 'svelte';
  import { wide } from '../lib/ui.svelte.ts';
  import Hole from './Hole.svelte';
  import Marked from './Marked.svelte';

  /** The top of every page: its title, and the one sentence that explains the main word. */
  let { title, lead, hole, path, about, children }: { title: string; lead?: string; /** Where this page belongs to. */ path?: Snippet; /** More under the title, in place of the lead. */ about?: Snippet; /** Where the black hole is, if there is one. */ hole?: 'corner' | 'middle'; children?: Snippet } = $props();
</script>

<div class="top">
  {@render path?.()}
  <h1 class={{ long: title.length > 70 }} tabindex="-1"><Marked text={title} /></h1>
  {#if lead}<p class="lead">{lead}</p>{/if}
  {@render about?.()}
  {#if hole === 'corner'}<div class="corner"><Hole radius={wide.current ? 30 : 13} /></div>{/if}
</div>
{#if hole === 'middle'}<div class="middle"><Hole radius={wide.current ? 44 : 20} /></div>{/if}
{@render children?.()}

<style>
  .top { position: relative; display: grid; gap: 10px; justify-items: start; }
  .long { font-size: clamp(1.375rem, 1.25rem + .6vw, 1.75rem); max-width: 30em; text-wrap: pretty; }
  h1 { overflow-wrap: anywhere; }
  .top :global(.lead) { color: var(--dim); font-size: 1.0625rem; max-width: 52ch; }
  .corner { position: absolute; z-index: -1; right: 54px; top: 22px; translate: 50% -50%; }
  .middle { display: grid; place-items: center; height: 280px; }
  @media (min-width: 900px) { .corner { right: 130px; top: 60px; } .middle { height: 400px; } }
</style>
