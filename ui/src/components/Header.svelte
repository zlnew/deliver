<script lang="ts">
  import { client } from '../lib/client.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { href } from '../lib/router.svelte.ts';
  import type { Project } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import Icon from './Icon.svelte';
  import Logo from './Logo.svelte';

  let { projects, slug, onhelp }: { projects: Project[]; /** Null when none of them is open. */ slug: string | null; onhelp: () => void } = $props();
  const WORD = { Updating: 'Light arriving…', Reconnecting: 'Reaching out…', Offline: 'Out of reach', 'Out of date': 'Old light' };
</script>

<header>
  <button class="skip" onclick={focusTitle}>Fly to the page</button>
  <div class="brand"><Logo /><span>NovaLit</span></div>
  {#if projects.length}
    <select aria-label="Galaxy, your project" value={slug ?? ''} onchange={(e) => (location.hash = href(e.currentTarget.value, 'now'))}>
      {#if slug === null}<option value="" disabled>Choose a galaxy</option>{/if}
      {#each projects as p (p.slug)}<option value={p.slug}>{p.name}</option>{/each}
    </select>
  {/if}
  <div class="end">
    <!-- The room for the word is always there, so nothing moves when it comes. -->
    <span class={['slot', { kept: slug !== null }]}>
      {#if notice.shown === 'Updating'}<span class="word">Light arriving…</span>
      {:else if notice.shown}<button class="flat word" title="Shows the message about the connection" onclick={() => (notice.closed = false)}>{WORD[notice.shown]}</button>
      {:else if client.extras}<client.extras.Badge />{/if}
    </span>
    <button class="flat help" aria-label="What the light means" title="What the light means" onclick={onhelp}><Icon name="help" /></button>
  </div>
</header>

<style>
  header {
    position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 14px; height: calc(var(--head) + env(safe-area-inset-top)); container: head / inline-size;
    padding: env(safe-area-inset-top) max(var(--side), env(safe-area-inset-right)) 0 max(var(--side), env(safe-area-inset-left));
    isolation: isolate;
  }
  /* A text that goes up fades before it reaches the name. */
  header::before { content: ""; position: absolute; z-index: -1; inset: 0 0 -26px; background: linear-gradient(var(--bg) 68%, transparent); pointer-events: none; }
  /* At the top there is nothing to hide yet. */
  @supports (animation-timeline: scroll()) {
    header::before { opacity: 0; animation: dusk linear both; animation-timeline: scroll(); animation-range: 0 70px; }
    @keyframes dusk { to { opacity: 1; } }
  }
  .brand { display: flex; flex: none; align-items: center; gap: 10px; font-weight: 600; letter-spacing: -.015em; }
  .skip { position: fixed; z-index: 10; left: 12px; top: 0; translate: 0 -120%; background: var(--ink); color: var(--on); }
  .skip:focus { translate: 0 8px; }
  select { appearance: none; flex: 0 1 auto; min-width: 44px; min-height: 44px; padding: 0 2px; border: 0; background: none; color: var(--dim); font: inherit; font-size: .9375rem; cursor: pointer; text-overflow: ellipsis; }
  select { field-sizing: content; padding-right: 20px; background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23a49f94' stroke-width='1.4' stroke-linecap='round'%3E%3Cpath d='M2.500 4.500A5 5 0 0 0 9.500 4.500'/%3E%3C/svg%3E") right center / 12px no-repeat; }
  select:hover { color: var(--ink); }
  option { background: #1e1e1b; color: var(--ink); }
  .end { margin-left: auto; display: flex; flex: none; align-items: center; gap: 4px; }
  .slot { display: flex; justify-content: flex-end; align-items: center; min-height: 44px; }
  .word { font-size: .8125rem; font-weight: 500; color: var(--gold); white-space: nowrap; }
  button.word { min-height: 44px; padding-inline: 6px; }
  .help { min-width: 44px; min-height: 44px; margin-right: -12px; }
  @media (max-width: 899px) {
    header { gap: 10px; }
    .slot.kept { width: 6.25rem; }
  }
  /* A small phone, or large text: the name of the project matters more than ours. */
  @container head (max-width: 20.5rem) { .brand span { display: none; } }
</style>
