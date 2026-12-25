<script lang="ts">
  import { VIEWS, VIEW_TITLE, href, sectionOf } from '../lib/router.svelte.ts';
  import type { View } from '../lib/router.svelte.ts';
  import Icon from './Icon.svelte';

  let { slug, view, waiting }: { slug: string; view: View | null; /** How many things need the owner. */ waiting: number } = $props();
  const section = $derived(sectionOf(view));
  let nav: HTMLElement;
  /** Changes with the window and when the font arrives. */
  let width = $state(0);
  let place = $state({ left: 0, width: 0 });
  $effect(() => {
    void [width, view, waiting];
    const here = nav.querySelector<HTMLElement>('[aria-current]');
    if (here) place = { left: here.offsetLeft, width: here.offsetWidth };
  });
</script>

<nav aria-label="Main" bind:this={nav} bind:clientWidth={width}>
  {#if view}<span class="mark" aria-hidden="true" style:width="{place.width}px" style:transform="translateX({place.left}px)"></span>{/if}
  {#each VIEWS as v (v)}
    <a href={href(slug, v)} aria-current={v === view ? 'page' : v === section ? 'true' : undefined}><Icon name={v} />{VIEW_TITLE[v]}{#if v === 'now' && waiting}<span class="n">{waiting > 99 ? '99+' : waiting}<span class="sr"> {waiting === 1 ? 'needs' : 'need'} your eyes</span></span>{/if}</a>
  {/each}
</nav>

<style>
  .mark { position: absolute; left: 0; top: 4px; bottom: 4px; z-index: -1; border-radius: 999px; background: rgba(236, 232, 222, .12); transition: transform 420ms var(--ease), width 420ms var(--ease); }
  a { position: relative; display: flex; gap: 7px; align-items: center; justify-content: center; color: var(--dim); font-size: .9375rem; font-weight: 540; white-space: nowrap; transition: color 140ms; }
  a[aria-current] { color: var(--ink); }
  .n { min-width: 18px; padding: 0 5px; border-radius: 5px; background: var(--ink); color: var(--on); font-size: .75rem; line-height: 18px; text-align: center; font-weight: 640; }
  a:focus-visible { outline-offset: -3px; border-radius: 20px; }
  @media (hover: hover) { a:hover { color: var(--ink); } }
  @media (max-width: 899px) {
    nav {
      position: fixed; z-index: 5; inset: auto max(12px, env(safe-area-inset-right)) calc(10px + env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
      display: grid; grid-template-columns: repeat(4, 1fr); height: 62px; border-radius: 24px; background: var(--panel); isolation: isolate;
    }
    .mark { border-radius: 20px; }
    /* Large text grows until four names no longer fit beside each other. */
    a { flex-direction: column; gap: 3px; font-size: min(.75rem, 3.8vw); line-height: 1.3; }
    .n { position: absolute; top: 7px; left: calc(50% + 10px); min-width: 16px; padding: 0 4px; font-size: .6875rem; line-height: 16px; }
  }
  @media (min-width: 900px) {
    nav { position: fixed; z-index: 6; top: calc(12px + env(safe-area-inset-top)); left: 50%; translate: -50%; display: flex; height: 48px; padding: 0 4px; border-radius: 999px; background: rgba(28, 26, 21, .88); isolation: isolate; }
    a { padding: 0 20px; }
    nav :global(svg) { display: none; }
  }
</style>
