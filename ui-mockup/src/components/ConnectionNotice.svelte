<script lang="ts">
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { arrive, leave } from '../lib/motion.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import Icon from './Icon.svelte';
  /** Lies over the page, so nothing under it moves. Closing it leaves the word in the top bar. */
  const asOf = $derived(clock(connection.staleSince || connection.lastSynced));
</script>

{#if notice.shown && notice.shown !== 'Updating' && !notice.closed}
  <section aria-label="Connection" in:arrive={{ y: -10 }} out:leave>
    <div>
      {#if notice.shown === 'Reconnecting'}<p><strong>Reconnecting…</strong> The connection dropped. You can read, and decide again when it is back.</p>
      {:else if notice.shown === 'Offline'}<p><strong>Offline:</strong> you can read what is saved, but you cannot decide until you are back. <span class="more">{connection.lastSynced ? `This is how it was ${asOf}.` : ''}</span></p>
      {:else}<p><strong>This page may be out of date.</strong> You can still decide. <span class="more">The last update failed, so you see how it was {asOf}. If somebody was faster, nothing is saved and you are told.</span></p>{/if}
      {#if notice.shown === 'Offline'}<button onclick={() => connection.retry()}>Reconnect</button>
      {:else if notice.shown === 'Out of date'}<button onclick={() => connection.refresh()}>Try again</button>{/if}
    </div>
    <button class="flat" aria-label="Close this message" title="Close this message" onclick={() => (notice.closed = true)}><Icon name="close" /></button>
  </section>
{/if}

<style>
  section {
    pointer-events: auto; display: flex; align-items: flex-start; gap: var(--sp1); width: 100%; max-width: 560px; padding: 2px 2px var(--sp2) var(--sp4);
    border: 1px solid var(--rim); border-radius: 12px; background: #1d1d1a; box-shadow: var(--sheen), 0 12px 36px #0008;
  }
  div { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2) var(--sp3); padding-top: var(--sp2); }
  p { flex: 1 1 15rem; }
  strong { color: var(--gold); }
  .flat { flex: none; }
  /* Very large text: only what matters, so the buttons below stay in sight. The word in the top bar explains the rest. */
  @container app (max-width: 18rem) { .more { display: none; } }
</style>
