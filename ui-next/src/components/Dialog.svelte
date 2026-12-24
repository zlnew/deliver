<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Snippet } from 'svelte';
  import { sheet } from '../lib/motion.ts';
  import Icon from './Icon.svelte';

  /** A window on a wide screen, a bottom sheet on a phone. */
  let { title, eyebrow, onclose, busy = false, dirty = false, minHeight, children, footer }: {
    title: string;
    eyebrow?: string;
    onclose: () => void;
    /** A write is running: closing now would hide its result. */
    busy?: boolean;
    /** Something was typed. A stray tap outside must not throw it away. */
    dirty?: boolean;
    minHeight?: string;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  const id = $props.id();
  let dialog: HTMLDialogElement;
  let body: HTMLElement;
  const close = (): void => {
    if (!busy) onclose();
  };

  // Mounted means open. The parent removes the component to close it, so the closing transition
  // plays first and focus returns once the dialog is really gone.
  onMount(() => {
    const invoker = document.activeElement;
    // `closedby` closes on a click outside. Safari does not have it yet.
    const outside = (e: MouseEvent): void => {
      if (e.target === dialog && !dirty) close();
    };
    if (!('closedBy' in HTMLDialogElement.prototype)) dialog.addEventListener('click', outside);
    // Long text without a control in it still has to scroll by keyboard.
    const fit = (): void => {
      if (body.scrollHeight > body.clientHeight && !body.querySelector('a, button, input, select, textarea, summary')) body.tabIndex = 0;
      else body.removeAttribute('tabindex');
    };
    const watch = new MutationObserver(fit);
    watch.observe(body, { subtree: true, childList: true });
    dialog.showModal();
    fit();
    dialog.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    return () => {
      watch.disconnect();
      void tick().then(() => {
        if (document.querySelector('dialog[open]')) return;
        const usable = invoker instanceof HTMLElement && invoker !== document.body && invoker.isConnected && !invoker.closest('[inert]') && !invoker.matches(':disabled') && invoker.checkVisibility();
        const target = usable ? invoker : [...document.querySelectorAll<HTMLElement>('main h1')].find((h) => !h.closest('[inert]'));
        // An action may already have moved focus somewhere better.
        if (document.activeElement === document.body || document.activeElement === null) target?.focus({ preventScroll: true });
      });
    };
  });
</script>

<!-- `cancel` covers Escape, the phone's Back gesture and a click outside. -->
<dialog
  bind:this={dialog}
  aria-labelledby={id}
  closedby={dirty ? 'closerequest' : 'any'}
  style:min-height={minHeight}
  in:sheet
  out:sheet={{ out: true }}
  oncancel={(e) => { if (e.target !== dialog) return; e.preventDefault(); close(); }}
>
  <div class="heading">
    <div>{#if eyebrow}<small>{eyebrow}</small>{/if}<h2 {id} tabindex="-1">{title}</h2></div>
    <button class="flat" aria-label="Close" title="Close" disabled={busy} onclick={close}><Icon name="close" /></button>
  </div>
  <div class="body" bind:this={body}>{@render children()}</div>
  {#if footer}<footer>{@render footer()}</footer>{/if}
</dialog>

<style>
  dialog {
    background: var(--overlay); color: inherit; border: 1px solid var(--line); border-radius: 16px;
    width: min(92vw, 560px); max-width: none; padding: 0; max-height: 90dvh; overflow: hidden;
    box-shadow: var(--sheen), 0 20px 60px #0009;
    -webkit-backdrop-filter: var(--frost); backdrop-filter: var(--frost);
  }
  dialog[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr); }
  dialog::backdrop { background: rgba(5, 5, 4, .72); opacity: var(--shown, 1); }
  .heading { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp2); padding: var(--sp4); border-bottom: 1px solid var(--line); }
  .heading > div { display: grid; gap: var(--sp1); align-self: center; }
  .heading small { font: var(--s12)/1.5 var(--sans); }
  .heading button { margin: calc(-1 * var(--sp2)); display: grid; place-items: center; }
  .body { position: relative; padding: var(--sp4); overflow: auto; overscroll-behavior: contain; display: grid; align-content: start; gap: var(--sp4); grid-template-columns: minmax(0, 1fr); }
  footer {
    position: relative; display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--sp2);
    background: var(--dock); border-top: 1px solid var(--line); padding: var(--sp3) var(--sp4);
  }
  footer :global(button), footer :global(.button) { overflow-wrap: normal; }
  @media (max-width: 767px), (max-height: 480px) {
    dialog { width: 100%; max-width: 640px; max-height: calc(100dvh - 24px); margin: auto auto 0; border-width: 1px 0 0; border-radius: 16px 16px 0 0; }
    .heading, .body { padding-inline: max(var(--sp4), env(safe-area-inset-left)) max(var(--sp4), env(safe-area-inset-right)); }
    .body { padding-bottom: max(var(--sp4), env(safe-area-inset-bottom)); }
    footer { padding-bottom: calc(var(--sp3) + env(safe-area-inset-bottom)); }
    footer :global(button), footer :global(.button) { flex: 1 1 auto; }
    .body:has(+ footer) { padding-bottom: var(--sp4); }
  }
  /* With large text on a phone, lines in the bar would leave no room for the rest.
     There all of the window moves. */
  @container app (max-width: 18rem) {
    dialog:has(footer :global(.beside)) { overflow: auto; grid-template-rows: auto auto auto; }
    dialog:has(footer :global(.beside)) .body { overflow: visible; }
  }
  @media (max-height: 480px) {
    @container app (max-width: 30rem) {
      dialog:has(footer :global(.beside)) { overflow: auto; grid-template-rows: auto auto auto; }
      dialog:has(footer :global(.beside)) .body { overflow: visible; }
    }
    .heading { padding-block: var(--sp2); }
    .heading small { font: var(--s12)/1.5 var(--sans); }
  .heading button { margin-block: 0; }
    footer { padding-top: var(--sp2); padding-bottom: calc(var(--sp2) + env(safe-area-inset-bottom)); }
  }
</style>
