<script lang="ts">
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { router } from '../lib/router.svelte.ts';
  import { snapshots } from '../lib/snapshots.ts';
  import Key from './Key.svelte';
  import type { Snapshot } from '../lib/snapshots.ts';

  let { onretry = () => connection.retry() }: { onretry?: () => void } = $props();
  let copy = $state.raw<Snapshot | null>(null);
  $effect(() => {
    const slug = router.route.slug;
    if (slug) void snapshots.read(slug).then((found) => (copy = found ?? null));
  });
</script>

<section class="panel">
  <h2>You are offline</h2>
  {#if copy}
    <p class="dim">This list was saved on this device {clock(copy.syncedAt)}. It may be out of date.</p>
    <ul class="stack">
      {#each copy.rows as row (row.key)}<li><strong>{row.title}</strong><br /><span class="dim"><Key code={row.key} /> · {row.state}</span></li>{/each}
    </ul>
  {:else}
    <p>Nothing is saved on this device yet. Check your connection, then try again.</p>
  {/if}
  <div><button class="primary" onclick={onretry}>Reconnect</button></div>
</section>
