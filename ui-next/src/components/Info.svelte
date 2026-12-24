<script lang="ts">
  import { GLOSSARY } from '../lib/glossary.ts';
  import type { Entry, TermId } from '../lib/glossary.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import Icon from './Icon.svelte';

  /** Explains one word where it is used. Opens on click, so it works by touch and by keyboard. A
   *  native popover: Escape or a click outside closes it, and it works inside a dialog. Near the
   *  button on a wide screen, at the bottom edge on a phone. */
  let { id }: { id: TermId } = $props();
  const entry: Entry = $derived(GLOSSARY[id]);
  const uid = $props.id();
  let button: HTMLButtonElement;
  let tip: HTMLElement;
  let open = $state(false);
  let openedAt = 0;
  /** A dialog must not open another one, so the link to Help is left out there. */
  let inDialog = $state(false);

  function place(e: ToggleEvent): void {
    open = e.newState === 'open';
    if (!open) return;
    inDialog = button.closest('dialog') !== null;
    const at = button.getBoundingClientRect();
    openedAt = at.top;
    const below = at.bottom < innerHeight * 0.6;
    tip.style.setProperty('--x', `${Math.max(16, Math.min(at.left - 16, innerWidth - 376))}px`);
    tip.style.setProperty('--top', below ? `${at.bottom}px` : 'auto');
    tip.style.setProperty('--bottom', below ? 'auto' : `${innerHeight - at.top}px`);
  }
  /** Beside its button or not at all: once the button moves, the text would point at nothing. The
   *  event of a scroll that ended before the click can still arrive, and then nothing has moved. */
  function scrolled(): void {
    if (open && Math.abs(button.getBoundingClientRect().top - openedAt) > 4) tip.hidePopover();
  }
</script>

<svelte:window onscrollcapture={scrolled} />

<span class="info">
  <button type="button" class="flat" bind:this={button} popovertarget={uid} aria-label={entry.ask} title={entry.ask}><Icon name="info" /></button>
  <span id={uid} class="tip" bind:this={tip} popover="auto" role="group" aria-label={entry.ask} onbeforetoggle={place}>
    <span class="bar">
      <strong>{entry.term}</strong>
      <button type="button" class="flat" aria-label="Close" title="Close" popovertarget={uid} popovertargetaction="hide"><Icon name="close" /></button>
    </span>
    <span class="text">{entry.text}</span>
    <span class="text dim">For example: {entry.example}</span>
    {#if entry.also}<span class="text dim">Also called: {entry.also}.</span>{/if}
    {#if !inDialog}<button type="button" class="flat link" onclick={() => { tip.hidePopover(); overlay.help(id); }}>See all words</button>{/if}
  </span>
</span>

<style>
  .info { display: inline-flex; flex: none; vertical-align: middle; }
  /* A full-size target that takes no more room than the text next to it. */
  .info > button { padding: 0; margin: calc(-1 * var(--sp3)) calc(.5rem - 16px); width: 44px; min-width: 44px; flex: none; display: inline-grid; place-items: center; color: var(--dim); }
  /* It overlaps the words beside it, so hovering changes its colour and never paints over them. */
  @media (hover: hover) { .info > button:hover:not(:disabled) { background: none; color: var(--hover); } }
  .tip {
    position: fixed; inset: auto; left: var(--x); top: var(--top); bottom: var(--bottom); margin: 0; width: 360px; max-height: 80dvh; overflow: auto;
    padding: var(--sp3) var(--sp4) var(--sp3); border: 1px solid var(--rim); border-radius: 12px; background: #1d1d1a; color: var(--ink);
    box-shadow: var(--sheen), 0 12px 36px #000a; font: 400 var(--body)/1.5 var(--sans); letter-spacing: 0; text-align: left; white-space: normal;
  }
  .tip:popover-open { display: grid; gap: var(--sp2); }
  .tip::backdrop { background: none; }
  .bar { display: flex; align-items: center; justify-content: space-between; }
  .bar .flat { margin-right: calc(-1 * var(--sp3)); display: grid; place-items: center; }
  .text { display: block; }
  .tip .dim { color: var(--dim); }
  .link { justify-self: start; margin-left: calc(-1 * var(--sp1)); color: var(--gold); padding-inline: var(--sp1); }
  @media (max-width: 767px) {
    .tip {
      inset: auto 0 0; width: auto; max-width: none; border-width: 1px 0 0; border-radius: 16px 16px 0 0;
      padding: var(--sp2) max(var(--sp4), env(safe-area-inset-right)) calc(var(--sp4) + env(safe-area-inset-bottom)) max(var(--sp4), env(safe-area-inset-left));
    }
    .tip::backdrop { background: rgba(5, 5, 4, .5); }
  }
</style>
