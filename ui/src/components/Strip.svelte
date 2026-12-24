<script lang="ts">
  import type { Snippet } from 'svelte';
  import { arrive, leave } from '../lib/motion.ts';
  import Icon from './Icon.svelte';
  /** A message with an action. Lies over the page, so nothing under it moves. */
  let { label, onclose, children }: { label: string; onclose: () => void; children: Snippet } = $props();
</script>

<section aria-label={label} in:arrive|global={{ y: -10 }} out:leave|global>
  <div>{@render children()}</div>
  <button class="flat" aria-label="Close this message" title="Close this message" onclick={onclose}><Icon name="close" /></button>
</section>

<style>
  section {
    pointer-events: auto; display: flex; align-items: flex-start; gap: var(--sp1); width: 100%; max-width: 560px; padding: 2px 2px var(--sp2) var(--sp4);
    border: 1px solid var(--rim); border-radius: 12px; background: #1d1d1a; box-shadow: var(--sheen), 0 12px 36px #0008;
  }
  div { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2) var(--sp3); padding-top: var(--sp2); }
  div > :global(p) { flex: 1 1 15rem; }
  div :global(p > strong) { color: var(--gold); }
  .flat { flex: none; }
  /* Very large text: only what matters, so the buttons below stay in sight. */
  @container app (max-width: 18rem) { div :global(.more) { display: none; } }
</style>
