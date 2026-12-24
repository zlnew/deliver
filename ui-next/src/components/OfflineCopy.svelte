<script lang="ts">
  import type { Snippet } from 'svelte';
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import { snapshots } from '../lib/snapshots.ts';
  import Key from './Key.svelte';
  import type { Snapshot } from '../lib/snapshots.ts';

  let { onretry = () => connection.retry(), skeleton, chosen = $bindable(null) }: {
    onretry?: () => void;
    /** The page still waits for an answer. This is shown for as long as there is no saved list. */
    skeleton?: Snippet;
    /** The project of the saved list that was picked because the address names none: that is how the
     *  installed app starts. The parent keeps it, because this may be shown a second time in one start. */
    chosen?: string | null;
  } = $props();
  let copy = $state.raw<Snapshot | null>(null);
  $effect(() => {
    const slug = router.route.slug;
    if (slug) void snapshots.read(slug).then((found) => (copy = found ?? null));
    else void snapshots.latest().then((found) => {
      if (!found || router.route.slug) return;
      chosen = found.slug;
      // From here on the address says what is shown, and "Reconnect" opens the same project.
      router.go(href(found.slug, router.route.view), { replace: true });
    });
  });
</script>

{#if skeleton && !copy}{@render skeleton()}{:else}
<section class="panel">
  <h2>{skeleton ? 'The server does not answer yet' : 'You are offline'}</h2>
  {#if copy}
    <p class="dim">This list was saved on this device {clock(copy.syncedAt)}. It may be out of date. You can read it, but you cannot decide until {skeleton ? 'the server answers' : 'you are back'}.</p>
    {#if copy.slug === chosen}<p class="dim">The list saved most recently is for the project “{copy.slug}”.</p>{/if}
    <ul class="stack">
      {#each copy.rows as row (row.key)}<li><strong>{row.title}</strong><br /><span class="dim"><Key code={row.key} /> · {row.state}</span></li>{/each}
    </ul>
  {:else}
    <p>Nothing is saved on this device yet. Check your connection, then try again.</p>
  {/if}
  {#if !skeleton}<div><button class="primary" onclick={onretry}>Reconnect</button></div>{/if}
</section>
{/if}
