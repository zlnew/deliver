<script lang="ts">
  import { connection } from '../lib/connection.svelte.ts';
  import { updates } from '../lib/updates.svelte.ts';
  import Info from './Info.svelte';
  import Strip from './Strip.svelte';
  /** Only while a project is open and everything in it is up to date. It does not matter if somebody
   *  closed the message about the connection. A page that is loaded again without a server is worse
   *  than an old one. */
  const healthy = $derived(connection.status === 'Live' && !connection.staleSince);
  const shown = $derived(updates.ready && updates.safe && healthy);
  /** Said once for each new version, not each time the message comes back. */
  let said = $state(false);
  $effect(() => {
    if (!updates.ready) said = false;
    else if (shown) said = true;
  });
</script>

{#if shown}
  <Strip label="New version" onclose={() => (updates.ready = false)}>
    <p><strong>A new version of Deliver is ready.</strong><Info id="version" /> <span class="more">You can go on as before.</span> Finish what you are writing first<span class="more">: it is lost when the new version loads</span>.</p>
    <button onclick={() => updates.load()} disabled={updates.loading}>{updates.loading ? 'Loading…' : 'Load the new version'}</button>
  </Strip>
{/if}
<p class="sr" aria-live="polite">{said ? 'A new version of Deliver is ready.' : ''}</p>
