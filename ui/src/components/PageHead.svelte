<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { TermId } from '../lib/glossary.ts';
  import Info from './Info.svelte';
  /** Title, one line that says what the page is for, and the page's own actions. */
  let { title, count, lead, term, actions }: { title: string; count?: string | null; lead: string; term?: TermId; actions?: Snippet } = $props();
</script>

<div class="head">
  <h1 tabindex="-1">{title}{#if count !== undefined}<span class="count">{count ?? ''}</span>{/if}</h1>
  <p class="dim">{lead}{#if term}<Info id={term} />{/if}</p>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  /* Actions sit beside the title when they fit there, and under the text when they do not. */
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp1) var(--sp3); }
  h1 { flex: 1 1 auto; min-height: 2.75rem; display: flex; align-items: center; }
  p { order: 2; flex: 1 0 100%; }
  .count { margin-left: var(--sp2); font: .875rem var(--mono); color: var(--dim); letter-spacing: 0; }
  .actions { order: 1; display: flex; flex-wrap: wrap; gap: var(--sp2); }
  @container (max-width: 30rem) { .actions:has(> :global(:nth-child(2))) { order: 3; margin-top: var(--sp1); } }
</style>
