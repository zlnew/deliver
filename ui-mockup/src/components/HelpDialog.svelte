<script lang="ts">
  import { onMount } from 'svelte';
  import { TERMS } from '../lib/glossary.ts';
  import { matches } from '../lib/domain.ts';
  import { client } from '../lib/client.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import Dialog from './Dialog.svelte';
  import Disclosure from './Disclosure.svelte';
  import Flow from './Flow.svelte';
  import Icon from './Icon.svelte';
  import { VIEW_TITLE } from '../lib/router.svelte.ts';
  import type { View } from '../lib/router.svelte.ts';

  /** Everything a newcomer can ask: the short tour, how work moves, and every word. */
  let q = $state('');
  let list: HTMLElement;
  const named = (term: string): number => Number(q.trim() !== '' && matches(q, term));
  /** The word itself first, then the entries that only mention it. */
  const found = $derived(TERMS.filter((t) => matches(q, t.term, t.also, t.text, t.example)).sort((a, b) => named(b.term) - named(a.term)));
  onMount(() => {
    if (!overlay.term) return;
    const entry = list.querySelector<HTMLElement>(`[data-term="${overlay.term}"]`);
    entry?.scrollIntoView({ block: 'start' });
    entry?.focus({ preventScroll: true });
  });
  const COUNTERS: [View, string][] = [
    ['attention', 'items that wait for your decision'], ['specs', 'drafts that you can approve'], ['tasks', 'tasks that are ready to start'], ['ledger', 'receipts of finished work'],
  ];
  const KEYS: [string, string][] = [
    ['?', 'Open this help'], ['P', 'Switch project'], ['Alt + 1 to 5', 'Go to a section'], ['Esc', 'Close a window, or go back to the list'],
  ];
</script>

<Dialog title="Help" onclose={() => (overlay.current = null)} minHeight="min(720px, 88dvh)">
  <section class="stack" aria-labelledby="how-title">
    <h3 id="how-title">How work moves</h3>
    <Flow />
    <div class="row"><button onclick={() => (overlay.current = 'guide')}>Take the short tour</button><button onclick={() => (overlay.current = 'connection')}>Connection and sign-out</button></div>
    {#if client.demoToken}<p class="dim">This is a demo. All companies, files and people in it are made up. Reload the page to start over.</p>{/if}
  </section>
  <section class="stack rule" aria-labelledby="words-title" bind:this={list}>
    <h3 id="words-title">Words, explained</h3>
    <input type="search" aria-label="Search words" placeholder="Search, for example: receipt" bind:value={q} />
    <p role="status" class={found.length ? 'sr' : ''}>{found.length ? `${found.length} words` : `No word matches “${q}”. Try a shorter one.`}</p>
    <dl>
      {#each found as t (t.id)}
        <div class={["entry", { here: overlay.term === t.id }]} data-term={t.id} tabindex="-1">
          <dt>{t.term}</dt>
          <dd>{t.text}</dd>
          <dd class="dim">For example: {t.example}</dd>
          {#if t.also}<dd class="dim">Also called: {t.also}.</dd>{/if}
        </div>
      {/each}
    </dl>
  </section>
  <section class="stack rule" aria-labelledby="counters-title">
    <h3 id="counters-title">Numbers in the menu</h3>
    <p class="dim">A small number next to a section counts what is there. No number means that there is nothing.</p>
    <ul class="counters">{#each COUNTERS as [view, text] (view)}<li><Icon name={view} /><span><strong>{VIEW_TITLE[view]}</strong> <span class="dim">{text}</span></span></li>{/each}</ul>
  </section>
  <section class="rule">
    <Disclosure title="Keyboard shortcuts">
      <ul class="keys">{#each KEYS as [key, does] (key)}<li><kbd>{key}</kbd>{does}</li>{/each}</ul>
    </Disclosure>
  </section>
</Dialog>

<style>
  dl { margin: 0; display: grid; }
  .entry { display: grid; gap: var(--sp1); padding: var(--sp3); margin-inline: calc(-1 * var(--sp3)); border-radius: 8px; }
  .entry + .entry { border-top: 1px solid var(--line); border-radius: 0 0 8px 8px; }
  .entry.here { background: var(--wash); box-shadow: inset 2px 0 var(--gold); }
  .entry:focus-visible { outline: none; }
  dt { font-weight: 600; }
  dd { margin: 0; }
  .counters { display: grid; gap: var(--sp2); }
  .counters li { display: flex; align-items: center; gap: var(--sp3); }
  .keys { display: grid; gap: var(--sp2); }
  .keys li { display: flex; flex-wrap: wrap; gap: var(--sp1) var(--sp3); align-items: baseline; }
  kbd { font: var(--s12) var(--mono); min-width: 7rem; color: var(--gold); }
</style>
