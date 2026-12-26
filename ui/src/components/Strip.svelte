<script lang="ts">
  import type { Snippet } from 'svelte';
  import { arrive, leave } from '../lib/motion.ts';
  import Icon from './Icon.svelte';
  /** A message with an action. Lies over the page, so nothing under it moves. */
  let { label, onclose, children }: { label: string; onclose: () => void; children: Snippet } = $props();
</script>

<section aria-label={label} in:arrive|global out:leave|global>
  <div>{@render children()}</div>
  <button class="flat" aria-label="Let this message fade" title="Let this message fade" onclick={onclose}><Icon name="close" /></button>
</section>

<style>
  section { pointer-events: auto; display: flex; align-items: flex-start; gap: 4px; width: 100%; max-width: 560px; padding: 6px 6px 12px 18px; border-radius: 24px; background: radial-gradient(120% 160% at 90% -30%, rgba(236, 232, 222, .12), transparent 60%), rgba(12, 12, 11, .97); box-shadow: 0 0 60px 30px var(--bg); font-size: .9375rem; }
  div { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding-top: 8px; }
  div > :global(p) { flex: 1 1 15rem; color: var(--dim); }
  div :global(p > strong) { color: var(--ink); font-weight: 560; }
  .flat { flex: none; min-width: 44px; padding: 0; }
</style>
