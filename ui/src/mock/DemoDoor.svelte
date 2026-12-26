<script lang="ts">
  import { DEMO_TOKEN } from './index.ts';

  let { busy, opening, problem, onenter }: { busy: boolean; opening: boolean; problem: string; onenter: (token: string) => void } = $props();
</script>

<section aria-labelledby="demo-title">
  <h2 id="demo-title">Just looking?</h2>
  <p class="dim">This sky is made up. No key needed, and nothing here can break.</p>
  {#if problem}<p role="alert" class="bad">{problem}</p>{/if}
  <button class="primary" disabled={busy} onclick={() => onenter(DEMO_TOKEN)}>{opening ? 'Opening…' : 'Look at a made-up sky'}</button>
</section>

<style>
  section { display: grid; gap: 12px; justify-items: start; margin-top: 40px; }
</style>
