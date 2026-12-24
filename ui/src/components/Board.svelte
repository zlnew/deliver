<script lang="ts">
  import type { Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import { arrive, leave, ms, settle } from '../lib/motion.ts';
  import { desktop, focusOn } from '../lib/ui.svelte.ts';
  import type { TermId } from '../lib/glossary.ts';
  import Icon from './Icon.svelte';
  import Legend from './Legend.svelte';
  import PageHead from './PageHead.svelte';
  import Pane from './Pane.svelte';
  import Skeleton from './Skeleton.svelte';

  /**
   * List and detail, used by Attention and Tasks. Wide: side by side. Narrow: the detail is a page
   * that slides over the list. The list stays mounted under it, so Back finds it untouched.
   */
  let { name, title, lead, term, count, loading, filtering, selected, onback, filters, notice, actions, list, detail }: {
    name: string;
    title: string;
    /** What this page is for, in one line. */
    lead: string;
    term?: TermId;
    /** With its unit: "8 waiting". */
    count: string | null;
    /** First load: 'quiet' before the skeleton delay, 'shown' after it. */
    loading: 'quiet' | 'shown' | null;
    filtering: boolean;
    /** Key of the open item. On a wide screen the first row may be open without being chosen. */
    selected: string | null;
    onback: () => void;
    filters: Snippet;
    notice?: Snippet;
    actions?: Snippet;
    list: Snippet;
    detail: Snippet<[string]>;
  } = $props();

  let filterOpen = $state(false);
  const covering = $derived(!desktop.current && selected !== null);

  let last: string | null = null;
  $effect(() => {
    const open = covering ? selected : null;
    if (open && !last) void focusOn('.ticket h2');
    if (!open && last) void focusOn(`[data-row="${last}"]`, '[data-row]', 'main h1');
    last = open;
  });
  function toggleFilters(): void {
    filterOpen = !filterOpen;
    if (filterOpen) void focusOn('.toolbar input');
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && covering && !document.querySelector('dialog[open]')) onback(); }} />

<Pane {name} covered={covering}>
  <PageHead {title} {count} {lead} {term}>
    {#snippet actions()}
      <button class={['filter', { gold: filtering }]} aria-expanded={filterOpen} onclick={toggleFilters}>
        <Icon name="search" />Search{#if filtering}<span class="on">filtered</span>{/if}
      </button>
    {/snippet}
  </PageHead>
  {@render notice?.()}
  <div class={['split', { two: desktop.current && (selected !== null || loading !== null) }]}>
    <div class="master">
      {#if filterOpen}
        <div class="toolbar" transition:slide={{ duration: ms('base') }}><div class="row">{@render filters()}</div></div>
      {/if}
      <Legend />
      {@render list()}
      {@render actions?.()}
    </div>
    {#if desktop.current && selected}
      {#key selected}<div class="side" in:settle>{@render detail(selected)}</div>{/key}
    {:else if desktop.current && loading}
      <!-- Holds the second column, so the list does not start wide and then shrink. -->
      <div class={['side panel hold', { shown: loading === 'shown' }]} aria-hidden="true"><Skeleton shape="lines" count={3} /><Skeleton shape="detail" /></div>
    {/if}
  </div>
</Pane>
{#if covering && selected}
  <div class="page" in:arrive={{ x: 24 }} out:leave={{ x: 24 }}>
    <Pane name="{name}/{selected}">
      <div class="top"><h1 class="sr" tabindex="-1">{title}</h1><button class="flat back" onclick={onback}><Icon name="back" />Back to {title}</button></div>
      {@render notice?.()}
      {@render detail(selected)}
    </Pane>
  </div>
{/if}

<style>
  .page { grid-area: 1 / 1; min-height: 0; display: grid; }
  .top { margin-bottom: calc(-1 * var(--sp2)); }
  .back, .filter { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp2); }
  .back { margin-left: calc(-1 * var(--sp3)); color: var(--gold); }
  .on { font-size: var(--s12); padding: 0 var(--sp1); border-radius: 4px; background: var(--wash); }
  .master { display: grid; align-content: start; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  @media (max-width: 1023px) {
    .split:has(:global(.action-bar)) { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); }
    .master:has(:global(.action-bar)) { display: flex; flex-direction: column; }
  }
  .hold { opacity: 0; transition: opacity var(--t-base) var(--ease); }
  .hold.shown { opacity: 1; }
  @media (min-width: 1024px) {
    .two { display: grid; align-items: start; gap: var(--sp5); grid-template-columns: minmax(0, 36fr) minmax(0, 64fr); }
    /* Stays in view while a long list scrolls. */
    .side { position: sticky; top: 24px; }
  }
</style>
