<script lang="ts">
  import { notice } from '../lib/notice.svelte.ts';
  import { pendingDecisions } from '../lib/ui.svelte.ts';
  import { updates } from '../lib/updates.svelte.ts';
  import Info from './Info.svelte';
  import Strip from './Strip.svelte';
  /** The connection is more urgent. And while nobody knows if a decision was saved, the page must not
   *  be loaded again: it would forget the decision. */
  const shown = $derived(updates.ready && !notice.message && !pendingDecisions.list.length);
</script>

{#if shown}
  <Strip label="New version" onclose={() => (updates.ready = false)}>
    <p><strong>A new version of Deliver is ready.</strong><Info id="version" /> <span class="more">You can go on as before. Finish what you are writing first: it is lost when the new version loads.</span></p>
    <button onclick={() => updates.load()} disabled={updates.loading}>{updates.loading ? 'Loading…' : 'Load the new version'}</button>
  </Strip>
{/if}
<p class="sr" aria-live="polite">{shown ? 'A new version of Deliver is ready.' : ''}</p>
