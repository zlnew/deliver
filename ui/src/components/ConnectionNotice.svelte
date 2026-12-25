<script lang="ts">
  import { connection } from '../lib/connection.svelte.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { clock } from '../lib/ui.svelte.ts';
  import Strip from './Strip.svelte';
  /** Closing it leaves the word in the header, which brings it back. */
  const time = $derived(connection.staleSince || connection.lastSynced);
</script>

{#if notice.message}
  <Strip label="Connection" onclose={() => (notice.closed = true)}>
    {#if notice.shown === 'Reconnecting'}<p><strong>Reconnecting…</strong> The connection dropped. You can still read this page.</p>
    {:else if notice.shown === 'Offline'}<p><strong>You are offline.</strong> You can still read this page.{time ? ` It is how it was ${clock(time)}.` : ''}</p>
      <button onclick={() => connection.retry()}>Reconnect</button>
    {:else}<p><strong>This page may be out of date.</strong> The last update failed, so you see how it was {clock(time)}.</p>
      <button onclick={() => connection.refresh()}>Try again</button>{/if}
  </Strip>
{/if}
