<script lang="ts">
  import type { Seen } from '../lib/act.svelte.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  /** Stands in the place of the buttons when something else is there than what was read. */
  let { seen, what }: { seen: Seen; what: string } = $props();
  function look(): void {
    seen.again();
    scrollTo(0, 0);
    void focusTitle();
  }
</script>

<div role="alert">
  <p><b class="gold">{what} changed while you were reading.</b> What you saw is old light. Look again before you decide.</p>
  <button onclick={look}>Look again</button>
</div>

<style>
  div { display: grid; gap: 10px; justify-items: start; margin-top: 16px; }
</style>
