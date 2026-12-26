<script lang="ts">
  import type { Act } from '../lib/act.svelte.ts';
  import { connection } from '../lib/connection.svelte.ts';
  /** Why the last thing that somebody did was not done. */
  let { act, onsent }: { act: Act; /** It worked on another try. */ onsent?: () => void } = $props();
  async function again(): Promise<void> {
    if (await act.again()) onsent?.();
  }
</script>

{#if act.error}
  <div role="alert" {@attach (e) => e.scrollIntoView({ block: 'nearest' })}>
    {#if act.unknown}
      <p><b>No echo came back.</b> Nobody knows if it arrived. Send it again: it counts only once.</p>
      <div class="acts"><button onclick={again} disabled={act.busy || !connection.canWrite}>{act.busy ? 'On its way…' : 'Send it again'}</button><button class="flat" onclick={() => act.forget()} disabled={act.busy}>Leave it in the dark</button></div>
    {:else}<p><b>It did not happen.</b> {act.error.message}</p>{/if}
  </div>
{/if}

<style>
  div[role=alert] { display: grid; gap: 10px; margin: 16px 0; padding: 4px 0 4px 18px; border-left: 1px solid var(--red); }
</style>
