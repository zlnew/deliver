<script lang="ts">
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import { snapshots } from '../lib/snapshots.ts';
  import Key from './Key.svelte';
  import type { Snapshot } from '../lib/snapshots.ts';

  let { onretry = () => connection.retry() }: { onretry?: () => void } = $props();
  let copy = $state.raw<Snapshot | null>(null);
  /** The address names no project: that is how the installed app starts. */
  let chosen = $state(false);
  $effect(() => {
    const slug = router.route.slug;
    if (slug) void snapshots.read(slug).then((found) => (copy = found ?? null));
    else void snapshots.latest().then((found) => {
      if (!found || router.route.slug) return;
      chosen = true;
      // From here on the address says what is shown, and "Reconnect" opens the same project.
      router.go(href(found.slug, router.route.view), { replace: true });
    });
  });
</script>

<section class="panel">
  <h2>You are offline</h2>
  {#if copy}
    <p class="dim">This list was saved on this device {clock(copy.syncedAt)}. It may be out of date. You can read it, but you cannot decide until you are back.</p>
    {#if chosen}<p class="dim">This is the project that you opened last: “{copy.slug}”.</p>{/if}
    <ul class="stack">
      {#each copy.rows as row (row.key)}<li><strong>{row.title}</strong><br /><span class="dim"><Key code={row.key} /> · {row.state}</span></li>{/each}
    </ul>
  {:else}
    <p>Nothing is saved on this device yet. Check your connection, then try again.</p>
  {/if}
  <div><button class="primary" onclick={onretry}>Reconnect</button></div>
</section>
