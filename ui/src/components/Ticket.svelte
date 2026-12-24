<script lang="ts">
  import type { Snippet } from 'svelte';
  import { EXPLAIN, NEXT_STEP, label } from '../lib/copy.ts';
  import type { Gates, StopReason } from '../lib/types.ts';
  import GateStrip from './GateStrip.svelte';
  import Key from './Key.svelte';
  import Info from './Info.svelte';
  import Stamp from './Stamp.svelte';

  /** The decision slip. Everything above the proof comes from the list row, so it is on screen in
   *  the first frame; only the proof waits for the server. */
  let { taskKey, pin, title, code, badge, reasons, gates, next, proof, dock }: {
    taskKey: string;
    /** Name and version of the spec it follows. Empty while that loads. */
    pin: string;
    title: string;
    code: string;
    badge?: string;
    reasons: StopReason[];
    gates: Gates | null;
    /** Replaces the usual next step. */
    next?: string | undefined;
    proof: Snippet;
    dock?: Snippet;
  } = $props();
  const first = $derived(reasons[0]);
</script>

<article class="ticket" aria-label={title}>
  <div class="scroll">
    <div class="identity">
      <div class="top"><span class="number"><Key code={taskKey} /><Info id="number" /></span><Stamp {code} text={badge} /></div>
      <h2 tabindex="-1">{title}</h2>
      <p class="dim pin">{pin ? `Follows the spec “${pin}` : ''}</p>
    </div>
    {#if first}
      <div class="pause">
        <h3>Why this needs you{#if first.code === 'SPEC_DRIFT'}<Info id="drift" />{:else if first.code === 'LOW_RISK_REQUIRED'}<Info id="risk" />{/if}</h3>
        <p>{EXPLAIN[first.code]}</p>
        <p class={first.code === 'AMBIGUITY_FLAGGED' ? 'question' : 'dim'}>{first.detail}</p>
        {#each reasons.slice(1) as r (r.code)}<p class="dim">Another reason: {label(r.code)}. {r.detail}</p>{/each}
        <p class="next"><strong>Usual next step:</strong> {next ?? NEXT_STEP[first.code]}</p>
      </div>
    {/if}
    {#if gates}<div class="checks"><h3>Checks<Info id="check" /></h3><GateStrip {gates} /></div>{/if}
    {@render proof()}
  </div>
  {#if dock}<footer>{@render dock()}</footer>{/if}
</article>

<style>
  .ticket {
    border: 1px solid var(--line); border-radius: 12px; background: var(--glass); box-shadow: var(--sheen), 0 12px 36px rgba(0, 0, 0, .24);
    display: grid; grid-template-columns: minmax(0, 1fr);
  }
  .scroll { display: grid; align-content: start; gap: var(--sp4); padding: var(--inset); grid-template-columns: minmax(0, 1fr); }
  .identity { display: grid; gap: var(--sp2); }
  .top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp1) var(--sp2); flex-wrap: wrap; }
  .number { display: flex; align-items: center; }
  .pin { min-height: 1.5em; font-size: var(--s13); }
  h2 { font-size: 1.25rem; }
  .pause { display: grid; gap: var(--sp1); padding-left: var(--sp3); border-left: 2px solid var(--gold); }
  .question { font-size: 1rem; padding: var(--sp2) 0; }
  .next { margin-top: var(--sp1); }
  .next strong { color: var(--gold); }
  .checks { display: grid; gap: var(--sp2); }
  /* Wraps to as many lines as it needs. It must never squeeze its buttons (Android report U01). */
  footer {
    position: sticky; bottom: 0; z-index: 1; display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--sp2);
    padding: var(--sp3) var(--inset); background: var(--dock); border-top: 1px solid var(--line); border-radius: 0 0 11px 11px;
    -webkit-backdrop-filter: var(--frost); backdrop-filter: var(--frost);
  }
  /* With large text on a phone, a bar with lines about the file would cover the file
     itself. There it stands under the file, and moves with it. */
  @container app (max-width: 18rem) { footer:has(:global(.beside)) { position: relative; } }
  @media (max-height: 480px) { @container app (max-width: 30rem) { footer:has(:global(.beside)) { position: relative; } } }
  @container app (max-width: 23rem) { footer :global(button), footer :global(.button) { flex: 1 1 auto; } }
  footer :global(button), footer :global(.button) { overflow-wrap: normal; }
  @media (min-width: 768px) {
    .scroll { gap: var(--sp5); }
    h2 { font-size: 1.3125rem; }
  }
  @media (min-width: 1024px) {
    /* Page padding, gap and heading, so the dock is on screen without scrolling. */
    .ticket { max-height: calc(100cqh - 4.25rem - 5rem); grid-template-rows: minmax(0, 1fr) auto; overflow: hidden; }
    .scroll { overflow: auto; overscroll-behavior: auto; }
  }
</style>
