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
      <p><b>No answer came back.</b> Nobody knows if this was saved. You can send it again: it counts only once.</p>
      <div class="acts"><button onclick={again} disabled={act.busy || !connection.canWrite}>{act.busy ? 'Sending…' : 'Send it again'}</button><button class="flat" onclick={() => act.forget()} disabled={act.busy}>Leave it</button></div>
    {:else}<p><b>This was not done.</b> {act.error.message}</p>{/if}
  </div>
{/if}

<style>
  div[role=alert] { display: grid; gap: 10px; margin: 16px 0; padding: 14px 18px; border: 1px solid var(--red); border-radius: 14px; }
</style>
