<script lang="ts">
  import Laws from '../components/Laws.svelte';
  import Page from '../components/Page.svelte';
  import Vista from '../components/Vista.svelte';
  import { client } from '../lib/client.ts';
  import { session } from '../lib/session.svelte.ts';

  let token = $state('');
  let busy = $state<'door' | 'token' | null>(null);
  let problem = $state('');
  let failed = $state<'door' | 'token'>('token');
  let field: HTMLInputElement;

  async function enter(how: 'door' | 'token', value: string): Promise<boolean> {
    failed = how;
    problem = '';
    busy = how;
    const error = await session.signIn(value);
    busy = null;
    if (error) {
      problem = error.code === 'UNAUTHORIZED' ? 'This key does not fit. Check that you copied all of it, or ask for a new one.'
        : error.code === 'NETWORK' ? 'You are out of reach. Check your connection and try again.' : `${error.message} Try again in a moment.`;
    }
    return error === null;
  }
  async function unlock(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    failed = 'token';
    if (!token.trim()) problem = 'The sky opens only with a key.';
    else if (await enter('token', token.trim())) return;
    field.focus();
  }
</script>

<Page title={session.message ? 'The sky closed' : '“Done” is a word. Proof is light.'} lead="A nova looks like a new star. But it was always there, gathering in the dark, until it could shine. Your work is like that.">
  {#snippet sky()}<Vista of="star" lit={0} />{/snippet}
  {#if session.message}<p class="said" role="status">{session.message}</p>{/if}
  {#if client.extras}
    <client.extras.Door busy={busy !== null} opening={busy === 'door'} problem={failed === 'door' ? problem : ''} onenter={(value) => enter('door', value)} />
  {/if}
  <form onsubmit={unlock} novalidate>
    <h2><label for="token">Your key, the access token</label></h2>
    <input id="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" bind:this={field} bind:value={token} aria-invalid={problem !== '' && failed === 'token'} aria-describedby="token-note" />
    <p class="dim" id="token-note">It lives in this tab only. Close the tab, and the sky closes.</p>
    {#if failed === 'token' && problem}<p role="alert" class="bad">{problem}</p>{/if}
    <button class={{ primary: !client.extras }} disabled={busy !== null}>{busy === 'token' ? 'Trying the key…' : 'Open the sky'}</button>
  </form>
  <section><h2>Six laws</h2><Laws /></section>
</Page>

<style>
  .said { margin-top: 24px; color: var(--gold); }
  form { display: grid; gap: 12px; justify-items: start; max-width: 26rem; margin-top: 40px; }
  section { max-width: 60rem; margin-top: 64px; }
  section h2 { margin-bottom: 22px; font-size: 1.375rem; }
</style>
