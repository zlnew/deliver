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
    {#if notice.shown === 'Reconnecting'}<p><strong>Reaching out…</strong> The sky went quiet. You can still read what is here.</p>
    {:else if notice.shown === 'Offline'}<p><strong>You are out of reach.</strong> What you see is old light.{time ? ` It is how it was ${clock(time)}.` : ''}</p>
      <button onclick={() => connection.retry()}>Reach out again</button>
    {:else}<p><strong>This is old light.</strong> You see how it was {clock(time)}. It may be different now.</p>
      <button onclick={() => connection.refresh()}>Look again</button>{/if}
  </Strip>
{/if}
