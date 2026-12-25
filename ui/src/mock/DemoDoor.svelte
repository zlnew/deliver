<script lang="ts">
  import { DEMO_TOKEN } from './index.ts';

  let { busy, opening, problem, onenter }: { busy: boolean; opening: boolean; problem: string; onenter: (token: string) => void } = $props();
</script>

<section aria-labelledby="demo-title">
  <h2 id="demo-title">Just looking?</h2>
  <p class="dim">The demo is made up. No password. Nothing is real, so you cannot break anything.</p>
  {#if problem}<p role="alert" class="bad">{problem}</p>{/if}
  <button class="primary" disabled={busy} onclick={() => onenter(DEMO_TOKEN)}>{opening ? 'Opening…' : 'Open the demo'}</button>
</section>

<style>
  section { display: grid; gap: 12px; justify-items: start; margin-top: 40px; }
</style>
