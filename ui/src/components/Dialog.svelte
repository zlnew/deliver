<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Snippet } from 'svelte';
  import { sheet } from '../lib/motion.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';

  let { title, onclose, busy = false, dirty = false, sky = false, children }: {
    title: string;
    onclose: () => void;
    /** A write is running: closing now would hide its result. */
    busy?: boolean;
    /** Something was typed. A stray tap outside must not throw it away. */
    dirty?: boolean;
    /** It fills the whole sky. */
    sky?: boolean;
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
<dialog class={{ sky }}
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
  /* Not a box over the page. The page goes dark, and at the edge of the dark is the first light. */
  dialog { width: min(34rem, 100vw); max-width: none; max-height: 88vh; max-height: 88dvh; overflow: auto; overscroll-behavior: contain; padding: 0; color: inherit; border: 0; background: none; scrollbar-width: none; }
  dialog::backdrop { background: radial-gradient(90vw 40vh at 78% -6%, rgba(236, 232, 222, .1), transparent 70%), rgba(6, 6, 5, .975); opacity: var(--shown, 1); }
  .sky { width: 100vw; height: 100vh; height: 100dvh; max-height: none; background: radial-gradient(80vw 46vh at 84% -8%, rgba(255, 226, 160, .13), transparent 70%), #070706; }
  .body { padding: 32px 30px; }
  .sky .body { position: relative; max-width: 60rem; margin: 0 auto; padding: calc(64px + env(safe-area-inset-top)) var(--side) calc(48px + env(safe-area-inset-bottom)); }
  h2 { font-size: 1.375rem; margin-bottom: 10px; }
  .sky h2 { font-size: clamp(1.875rem, 1.6rem + 1.2vw, 2.625rem); letter-spacing: -.028em; line-height: 1.1; }
  .body > :global(p) { max-width: 54ch; color: var(--dim); margin-bottom: 14px; }
</style>
