<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Snippet } from 'svelte';
  import { sheet } from '../lib/motion.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';

  let { title, onclose, busy = false, dirty = false, children }: {
    title: string;
    onclose: () => void;
    /** A write is running: closing now would hide its result. */
    busy?: boolean;
    /** Something was typed. A stray tap outside must not throw it away. */
    dirty?: boolean;
    children: Snippet;
  } = $props();

  const id = $props.id();
  let dialog: HTMLDialogElement;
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
    dialog.showModal();
    dialog.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    return () => {
      void tick().then(() => {
        if (document.querySelector('dialog[open]')) return;
        // An action may already have moved focus somewhere better.
        if (document.activeElement !== document.body && document.activeElement !== null) return;
        const usable = invoker instanceof HTMLElement && invoker !== document.body && invoker.isConnected && !invoker.matches(':disabled') && invoker.checkVisibility();
        if (usable) invoker.focus({ preventScroll: true });
        else void focusTitle();
      });
    };
  });
</script>

<!-- `cancel` covers Escape, the phone's Back gesture and a click outside. -->
<dialog
  bind:this={dialog}
  aria-labelledby={id}
  closedby={dirty ? 'closerequest' : 'any'}
  in:sheet
  out:sheet={{ out: true }}
  oncancel={(e) => { if (e.target !== dialog) return; e.preventDefault(); close(); }}
>
  <div class="body">
    <h2 {id} tabindex="-1">{title}</h2>
    {@render children()}
  </div>
</dialog>

<style>
  dialog { width: min(32rem, calc(100vw - 32px)); max-height: 86vh; max-height: 86dvh; overflow: auto; overscroll-behavior: contain; padding: 0; color: inherit; border: 1px solid var(--edge); border-radius: 12px; background: var(--window); }
  dialog::backdrop { background: rgba(9, 9, 8, .7); opacity: var(--shown, 1); }
  /* A press on the edge of the window is not a press outside of it. */
  .body { padding: 26px; }
  h2 { font-size: 1.25rem; margin-bottom: 10px; }
  .body > :global(p) { color: var(--dim); margin-bottom: 14px; }
  @media (min-width: 900px) { dialog { width: 38rem; } }
</style>
