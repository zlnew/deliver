<script lang="ts">
  import { prefetchView } from '../lib/resources.ts';
  import { VIEWS, VIEW_TITLE, href, router } from '../lib/router.svelte.ts';
  import type { View } from '../lib/router.svelte.ts';
  import type { Project } from '../lib/types.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import Icon from './Icon.svelte';

  /** `slug` is null while there is nothing to navigate: signed out, offline start, no projects. */
  let { slug, project }: { slug: string | null; project: Project | undefined } = $props();

  const badge = $derived.by((): Record<View, number | null> => {
    const s = project?.stats;
    return {
      attention: s?.open_attention ?? null, specs: s?.draft_specs ?? null, tasks: s ? (s.by_state.READY ?? 0) : null,
      ledger: s ? (s.by_state.DELIVERED ?? 0) : null, pulse: null,
    };
  });
  /** The number is never alone: a wide menu shows the word, a small one has it for screen readers and
   *  as a tooltip, and Help lists all four. */
  const MEANING: Record<View, [string, string]> = { attention: ['waiting', 'waiting'], specs: ['draft', 'drafts'], tasks: ['ready', 'ready'], ledger: ['receipt', 'receipts'], pulse: ['', ''] };
  const wordOf = (view: View): string => MEANING[view][badge[view] === 1 ? 0 : 1];
</script>

<nav aria-label="Workspace">
  {#each VIEWS as view (view)}
    {const current = $derived(router.route.view === view)}
    <a
      href={slug ? href(slug, view) : undefined}
      role={slug ? undefined : 'link'}
      aria-disabled={slug ? undefined : 'true'}
      aria-current={current ? 'page' : undefined}
      title={badge[view] ? `${VIEW_TITLE[view]}: ${badge[view]} ${wordOf(view)}` : undefined}
      onpointerenter={() => slug && prefetchView(slug, view)}
      onpointerdown={() => slug && prefetchView(slug, view)}
    >
      <Icon name={view} /><span class="name">{VIEW_TITLE[view]}</span>
      {#if badge[view]}
        <span class="badge" aria-hidden="true">{badge[view]}{' '}<span class="word">{wordOf(view)}</span></span><span class="sr">, {badge[view]} {wordOf(view)}</span>
      {/if}
    </a>
  {/each}
  <button class="flat help" aria-haspopup="dialog" onclick={() => overlay.help()}><Icon name="help" /><span class="name">Help</span></button>
</nav>

<style>
  /* Four shapes. Phone: icon over label. Very large text: two rows, so no label is cut or shrunk,
     with Help as the sixth cell. Tablet: icon beside label. Wide, or a phone on its side: a rail. */
  nav {
    grid-area: nav; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border-top: 1px solid var(--line); background: var(--chrome); box-shadow: var(--sheen);
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    -webkit-backdrop-filter: var(--frost); backdrop-filter: var(--frost);
  }
  a, .help {
    position: relative; display: grid; justify-items: center; align-content: center; gap: var(--sp1); min-height: 56px; padding: var(--sp1) 0; border-radius: 8px;
    color: var(--dim); font-size: var(--s12); font-weight: 500; transition: color var(--t-base), background-color var(--t-fast);
  }
  .help { display: none; }
  .name { overflow-wrap: normal; }
  .badge { position: absolute; top: var(--sp1); left: calc(50% + .75rem); font: var(--s12) var(--mono); }
  .word { display: none; font-family: var(--sans); }
  a::before { content: ""; position: absolute; top: 0; width: 24px; height: 2px; background: var(--gold); scale: 0 1; transition: scale var(--t-slow) var(--ease); }
  a[aria-current] { color: var(--gold); }
  a[aria-current]::before { scale: 1 1; }
  @media (hover: hover) { a[href]:hover { color: var(--hover); background: var(--raised); } }
  a[aria-disabled] { opacity: .52; cursor: not-allowed; }
  @container app (max-width: 18rem) {
    nav { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .help { display: grid; }
  }
  @container app (min-width: 44rem) {
    a { display: flex; align-items: center; justify-content: center; gap: var(--sp2); font-size: .875rem; }
    .badge { position: static; }
    a::before { left: calc(50% - 12px); }
  }
  /* Phone on its side: height is what is missing, so the bar moves to the edge. */
  @media (max-height: 480px) and (min-width: 560px) and (max-width: 1023px) {
    nav { grid-template-columns: minmax(0, 1fr); align-content: start; overflow: auto; border-top: 0; border-right: 1px solid var(--line); }
    a { display: grid; gap: 2px; min-height: 52px; font-size: var(--s12); }
    .help { display: none; }
    .badge { position: absolute; }
    a::before { left: 0; top: calc(50% - 12px); width: 2px; height: 24px; scale: 1 0; }
  }
  @media (min-width: 1024px) {
    nav { display: flex; flex-direction: column; align-items: stretch; gap: var(--sp1); padding: var(--sp3); border-top: 0; border-right: 1px solid var(--line); overflow: auto; }
    a, .help { flex: none; display: flex; align-items: center; justify-content: start; gap: var(--sp3); min-height: 44px; padding: var(--sp2) var(--sp3); font-size: .875rem; }
    .help { margin-top: auto; }
    a[aria-current] { background: var(--raised); }
    .badge { position: static; margin-left: auto; overflow-wrap: normal; }
    .word { display: inline; }
    a::before { left: 0; top: calc(50% - 12px); width: 2px; height: 24px; scale: 1 0; }
    /* Very large text: the number stays, its word is in the tooltip and for screen readers. */
    @container app (max-width: 50rem) { .word { display: none; } a, .help { gap: var(--sp1); padding-inline: var(--sp2); } }
  }
</style>
