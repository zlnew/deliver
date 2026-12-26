<script lang="ts">
  import { onMount } from 'svelte';
  /** Nothing is here yet. One faint point of light, and how long it is on its way: the real time. */
  let { since }: { /** From performance.now(). */ since?: number } = $props();
  const start = $derived(since ?? performance.now());
  let seconds = $state(0);
  onMount(() => {
    const count = (): void => { seconds = Math.floor((performance.now() - start) / 1000); };
    count();
    const timer = setInterval(count, 250);
    return () => clearInterval(timer);
  });
</script>

<div class="far" aria-busy="true">
  <i style:--grown={Math.min(1, seconds / 8)}></i>
  <p class="sr">Loading</p>
  <p class={{ on: seconds > 0 }} aria-hidden="true">This light has travelled for {seconds === 1 ? '1 second' : `${seconds} seconds`}</p>
</div>

<style>
  .far { display: grid; justify-items: center; gap: 26px; padding: clamp(60px, 16vh, 150px) 0 60px; }
  i { width: 4px; height: 4px; border-radius: 50%; background: #fff3d0; box-shadow: 0 0 calc(14px + 26px * var(--grown)) calc(2px + 8px * var(--grown)) rgba(255, 226, 160, calc(.34 + .3 * var(--grown))); }
  p:not(.sr) { color: var(--dim); opacity: 0; }
  p.on { opacity: 1; }
</style>
