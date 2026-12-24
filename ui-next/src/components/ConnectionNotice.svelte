<script lang="ts">
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import Strip from './Strip.svelte';
  /** Lies over the page, so nothing under it moves. Closing it leaves the word in the top bar. */
  const asOf = $derived(clock(connection.staleSince || connection.lastSynced));
</script>

{#if notice.message}
  <Strip label="Connection" onclose={() => (notice.closed = true)}>
    {#if notice.shown === 'Reconnecting'}<p><strong>Reconnecting…</strong> The connection dropped. You can read, and decide again when it is back.</p>
    {:else if notice.shown === 'Offline'}<p><strong>Offline:</strong> you can read what is saved, but you cannot decide until you are back. <span class="more">{connection.lastSynced ? `This is how it was ${asOf}.` : ''}</span></p>
    {:else}<p><strong>This page may be out of date.</strong> You can still decide. <span class="more">The last update failed, so you see how it was {asOf}. If somebody was faster, nothing is saved and you are told.</span></p>{/if}
    {#if notice.shown === 'Offline'}<button onclick={() => connection.retry()}>Reconnect</button>
    {:else if notice.shown === 'Out of date'}<button onclick={() => connection.refresh()}>Try again</button>{/if}
  </Strip>
{/if}
