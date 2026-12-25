<script lang="ts">
  import Page from '../components/Page.svelte';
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
      problem = error.code === 'UNAUTHORIZED' ? 'That token was not accepted. Check that you copied all of it, or ask for a new one.'
        : error.code === 'NETWORK' ? 'Deliver cannot be reached. Check your connection and try again.' : `${error.message} Try again in a moment.`;
    }
    return error === null;
  }
  async function unlock(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    failed = 'token';
    if (!token.trim()) problem = 'Enter the access token.';
    else if (await enter('token', token.trim())) return;
    field.focus();
  }
</script>

<Page title={session.message ? 'Sign in again' : 'Welcome to Deliver'} lead="Agents say “done”. Deliver looks if there is proof.">
  {#if session.message}<p class="said" role="status">{session.message}</p>{/if}
  {#if client.extras}
    <client.extras.Door busy={busy !== null} opening={busy === 'door'} problem={failed === 'door' ? problem : ''} onenter={(value) => enter('door', value)} />
  {/if}
  <form onsubmit={unlock} novalidate>
    <h2><label for="token">Access token</label></h2>
    <input id="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" bind:this={field} bind:value={token} aria-invalid={problem !== '' && failed === 'token'} aria-describedby="token-note" />
    <p class="dim" id="token-note">It is kept for this tab only. Closing the tab signs you out.</p>
    {#if failed === 'token' && problem}<p role="alert" class="bad">{problem}</p>{/if}
    <button class={{ primary: !client.extras }} disabled={busy !== null}>{busy === 'token' ? 'Checking…' : 'Sign in'}</button>
  </form>
</Page>

<style>
  .said { margin-top: 24px; color: var(--gold); }
  form { display: grid; gap: 12px; justify-items: start; max-width: 26rem; margin-top: 40px; }
</style>
