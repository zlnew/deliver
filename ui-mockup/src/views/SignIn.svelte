<script lang="ts">
  import ActionError from '../components/ActionError.svelte';
  import Flow from '../components/Flow.svelte';
  import Info from '../components/Info.svelte';
  import Pane from '../components/Pane.svelte';
  import { client } from '../lib/client.ts';
  import { session } from '../lib/session.svelte.ts';
  import { Submission } from '../lib/submission.svelte.ts';

  let token = $state('');
  let busy = $state<'demo' | 'token' | null>(null);
  let problem = $state('');
  let failed = $state<'demo' | 'token'>('token');
  let field: HTMLInputElement;
  const submission = new Submission();

  async function enter(how: 'demo' | 'token', value: string): Promise<boolean> {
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

<Pane name="sign-in">
  <div class="welcome">
    <div class="words">
      <h1 tabindex="-1">{session.message ? 'Sign in again' : 'Welcome to Deliver'}</h1>
      {#if session.message}<p class="gold" role="status">{session.message}</p>{/if}
      <p class="lead">AI agents do the work. You decide what gets finished.</p>
    </div>
    <div class="doors">
      {#if client.demoToken}
        {const demo = $derived(client.demoToken)}
        <section class="panel first" aria-labelledby="demo-title">
          <h2 id="demo-title">Just looking?</h2>
          <p>The demo is a made-up company with example work. No password. Nothing is real, so you cannot break anything.</p>
          {#if failed === 'demo'}<ActionError {submission} {problem} />{/if}
          <button class="primary wide" disabled={busy !== null} onclick={() => enter('demo', demo)}>{busy === 'demo' ? 'Opening…' : 'Open the demo'}</button>
        </section>
      {/if}
      <form class="panel" onsubmit={unlock} novalidate>
        <h2>I have an access token</h2>
        <div class="field">
          <span class="label"><label for="token">Access token</label><Info id="token" /></span>
          <input id="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" bind:this={field} bind:value={token} aria-invalid={problem !== '' && failed === 'token'} aria-describedby="token-note" />
          <p class="dim" id="token-note">Kept for this tab only. Closing the tab signs you out.</p>
        </div>
        {#if failed === 'token'}<ActionError {submission} {problem} />{/if}
        <button class={['wide', { primary: !client.demoToken }]} disabled={busy !== null}>{busy === 'token' ? 'Checking…' : 'Sign in'}</button>
      </form>
    </div>
    <section class="how" aria-labelledby="how-title"><h2 id="how-title">How it works</h2><Flow /></section>
  </div>
</Pane>

<style>
  .welcome { display: grid; gap: var(--sp5); width: 100%; max-width: 480px; margin: auto; padding-block: var(--sp3); }
  .words { display: grid; gap: var(--sp2); }
  h1 { font-size: 1.75rem; }
  .lead { font-size: 1.0625rem; color: var(--bone); }
  .doors { display: grid; gap: var(--sp4); }
  .first { border-color: var(--rim); }
  .field { display: grid; gap: var(--sp1); }
  .label { display: flex; align-items: center; }
  .wide { width: 100%; }
  .how { display: grid; gap: var(--sp4); }
  @media (min-width: 1024px) {
    .welcome { max-width: 960px; grid-template: "words doors" auto "how doors" 1fr / minmax(0, 1fr) minmax(0, 1fr); gap: var(--sp5) var(--sp7); padding-block: var(--sp7); }
    .words { grid-area: words; }
    .doors { grid-area: doors; align-content: start; }
    .how { grid-area: how; align-content: start; }
    h1 { font-size: 2rem; }
  }
</style>
