<script lang="ts">
  import { fade } from 'svelte/transition';
  import { prefersReducedMotion } from 'svelte/motion';
  import { light } from '../lib/light.svelte.ts';
  import Marked from './Marked.svelte';

  /** The last proof of a star arrived. One flash lights the whole page, once, and lets everything be pressed. */
  $effect(() => {
    if (!light.nova) return undefined;
    const timer = setTimeout(() => (light.nova = null), 5200);
    return () => clearTimeout(timer);
  });
</script>

<div class="nova" role="status">
  {#if light.nova}
    {#key light.nova}
      {#if !prefersReducedMotion.current}<i class="flash"></i>{/if}
      <div class="words" in:fade={{ duration: 500, delay: prefersReducedMotion.current ? 0 : 350 }} out:fade={{ duration: 700 }}>
        <i class="star"></i>
        <b>A star went nova</b><span><Marked text={light.nova.title} /></span><small>Every planet is lit. Nothing is left to believe.</small>
      </div>
    {/key}
  {/if}
</div>

<style>
  .nova { position: fixed; z-index: 12; inset: 0; display: grid; place-items: center; overflow: hidden; pointer-events: none; }
  .words { position: relative; }
  .flash { position: absolute; left: calc(50% - 50vmax); top: calc(50% - 50vmax); width: 100vmax; height: 100vmax; background: radial-gradient(closest-side, #fffaf0, rgba(255, 236, 190, .8) 12%, rgba(255, 226, 160, .34) 34%, transparent 70%); opacity: 0; will-change: transform, opacity; animation: flash 1.8s ease-out both; }
  .words { display: grid; justify-items: center; gap: 4px; padding: 110px 90px; max-width: 100vw; text-align: center; overflow-wrap: anywhere; background: radial-gradient(closest-side, rgba(9, 9, 8, .97) 62%, rgba(9, 9, 8, .7) 80%, transparent); }
  .words b { font-size: clamp(1.75rem, 1.5rem + 1.4vw, 2.5rem); font-weight: 560; letter-spacing: -.025em; }
  .words span { color: var(--lit); font-size: 1.125rem; font-weight: 540; }
  .words small { font-size: 1rem; }
  .star { width: 14px; height: 14px; margin-bottom: 34px; border-radius: 50%; background: #fff8e6; box-shadow: 0 0 50px 16px rgba(255, 226, 160, .6), 0 0 120px 50px rgba(255, 226, 160, .22); }
  @keyframes flash { 0% { opacity: 0; transform: scale(.4); } 16% { opacity: .8; } 100% { opacity: 0; transform: scale(2.6); } }
</style>
