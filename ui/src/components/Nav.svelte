<script lang="ts">
  import { VIEWS, VIEW_TITLE, href, sectionOf } from '../lib/router.svelte.ts';
  import type { View } from '../lib/router.svelte.ts';
  import Icon from './Icon.svelte';

  let { slug, view, waiting }: { slug: string; view: View | null; /** How many things need the owner. */ waiting: number } = $props();
  const section = $derived(sectionOf(view));
</script>

<nav aria-label="Main">
  {#each VIEWS as v (v)}
    <a href={href(slug, v)} aria-current={v === view ? 'page' : v === section ? 'true' : undefined}><Icon name={v} />{VIEW_TITLE[v]}{#if v === 'now' && waiting}<span class="n">{waiting > 99 ? '99+' : waiting}<span class="sr"> {waiting === 1 ? 'needs' : 'need'} your eyes</span></span>{/if}</a>
  {/each}
</nav>

<style>
  /* The light rises over the edge where you are. It belongs to the link, so it can not be anywhere else. */
  a { position: relative; isolation: isolate; display: flex; gap: 7px; align-items: center; justify-content: center; color: var(--dim); font-size: .9375rem; font-weight: 540; white-space: nowrap; transition: color 200ms; }
  a::before { content: ""; position: absolute; z-index: -1; opacity: 0; transition: opacity 420ms var(--ease); pointer-events: none; }
  a[aria-current] { color: var(--ink); }
  a[aria-current]::before { opacity: 1; }
  .n { min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--ink); color: var(--on); font-size: .75rem; line-height: 18px; text-align: center; font-weight: 640; }
  a:focus-visible { outline-offset: -4px; border-radius: 20px; }
  @media (hover: hover) { a:hover { color: var(--ink); } }
  @media (max-width: 899px) {
    nav { position: fixed; z-index: 5; inset: auto 0 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); height: calc(66px + env(safe-area-inset-bottom)); padding: 0 max(8px, env(safe-area-inset-right)) env(safe-area-inset-bottom) max(8px, env(safe-area-inset-left)); background: var(--bg); }
    /* What is under the edge is gone, not cut. */
    nav::before { content: ""; position: absolute; inset: -36px 0 100%; background: linear-gradient(transparent, var(--bg)); pointer-events: none; }
    nav::after { content: ""; position: absolute; inset: 0 0 auto; height: 1px; background: linear-gradient(90deg, transparent, rgba(236, 232, 222, .2) 20% 80%, transparent); }
    a::before { inset: 0; background: radial-gradient(34px 1.5px at 50% 0, var(--ink) 40%, transparent), radial-gradient(46px 30px at 50% 0, rgba(236, 232, 222, .2), transparent); }
    a { flex-direction: column; gap: 3px; font-size: min(.75rem, 3.8vw); line-height: 1.3; }
    .n { position: absolute; top: 8px; left: calc(50% + 9px); min-width: 16px; padding: 0 4px; font-size: .6875rem; line-height: 16px; }
  }
  @media (min-width: 900px) {
    nav { position: fixed; z-index: 6; top: env(safe-area-inset-top); left: 50%; translate: -50%; display: flex; height: var(--head); }
    a { padding: 0 22px; }
    a::before { inset: 0; background: radial-gradient(30px 1.5px at 50% 0, var(--ink) 40%, transparent), radial-gradient(38px 40px at 50% 0, rgba(236, 232, 222, .17), transparent); }
    nav :global(svg) { display: none; }
  }
</style>
