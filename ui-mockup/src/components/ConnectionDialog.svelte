<script lang="ts">
  import { clock } from '../lib/copy.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { client } from '../lib/client.ts';
  import { session } from '../lib/session.svelte.ts';
  import { snapshots } from '../lib/snapshots.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { overlay, toasts } from '../lib/ui.svelte.ts';
  import Dialog from './Dialog.svelte';

  const close = (): void => void (overlay.current = null);
  const MEANING = {
    Updating: 'Loading the newest data. You can decide as soon as it is here.',
    Reconnecting: 'The connection dropped. Deliver tries again by itself. You can read, but not decide.',
    Offline: 'Deliver cannot be reached. You can read what is saved, but not decide until you are back.',
    'Out of date': 'The last update failed, so this page may show old facts. You can still decide.',
  };
  function signOut(): void {
    close();
    session.signOut();
  }
  async function clearCopy(): Promise<void> {
    await snapshots.clear();
    close();
    toasts.show('The saved list is deleted.');
  }
</script>

<Dialog title="Connection" onclose={close}>
  <div class="well stack">
    <strong class={notice.shown ? 'gold' : 'ok'}>{notice.shown ?? 'Everything works'}</strong>
    <p>{notice.shown ? MEANING[notice.shown] : 'New work and decisions appear by themselves.'}</p>
    {#if connection.lastSynced}<p class="dim">Last update: {clock(connection.lastSynced)}</p>{/if}
  </div>
  {#if client.demoToken}<p>This is a demo with made-up data.</p>{/if}
  <p class="dim">
    {session.signedIn ? 'You are signed in for this tab only. Closing the tab signs you out.' : 'No sign-in is needed here. Task titles are saved on this device, so you can read them offline.'}
  </p>
  {#snippet footer()}
    {#if session.signedIn}<button class="danger" onclick={signOut}>Sign out</button>{:else}<button onclick={clearCopy}>Delete the saved list</button>{/if}
    {#if notice.shown === 'Offline'}<button class="primary" onclick={() => { connection.retry(); close(); }}>Reconnect</button>
    {:else if notice.shown === 'Out of date'}<button class="primary" onclick={() => { connection.refresh(); close(); }}>Try again</button>{/if}
  {/snippet}
</Dialog>
