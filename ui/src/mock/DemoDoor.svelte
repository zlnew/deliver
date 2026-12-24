<script lang="ts">
  import ActionError from '../components/ActionError.svelte';
  import { Submission } from '../lib/submission.svelte.ts';
  import { DEMO_TOKEN } from './index.ts';

  let { busy, opening, problem, onenter }: { busy: boolean; opening: boolean; problem: string; onenter: (token: string) => void } = $props();
  const submission = new Submission();
</script>

<section class="panel first" aria-labelledby="demo-title">
  <h2 id="demo-title">Just looking?</h2>
  <p>The demo is a made-up company with example work. No password. Nothing is real, so you cannot break anything.</p>
  <ActionError {submission} {problem} />
  <button class="primary wide" disabled={busy} onclick={() => onenter(DEMO_TOKEN)}>{opening ? 'Opening…' : 'Open the demo'}</button>
</section>

<style>
  .first { border-color: var(--rim); }
  .wide { width: 100%; }
</style>
