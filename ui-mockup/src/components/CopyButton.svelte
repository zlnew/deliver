<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  /** Copies one value and says so. `what` completes the sentence "Copy …". */
  let { text, what }: { text: string; what: string } = $props();
  let said = $state<'' | 'Copied' | 'Not copied'>('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let button: HTMLButtonElement;

  /** The clipboard API needs https or localhost. The old way still works without it. It has to sit
   *  next to the button: outside an open dialog nothing can be selected. */
  function byHand(): boolean {
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position:fixed;opacity:0;height:0;min-height:0;padding:0;border:0';
    button.after(field);
    field.select();
    const done = document.execCommand('copy');
    field.remove();
    button.focus({ preventScroll: true });
    return done;
  }
  async function copy(): Promise<void> {
    const done = await (navigator.clipboard ? navigator.clipboard.writeText(text).then(() => true, byHand) : byHand());
    said = done ? 'Copied' : 'Not copied';
    clearTimeout(timer);
    timer = setTimeout(() => (said = ''), 2500);
  }
  onDestroy(() => clearTimeout(timer));
</script>

<button type="button" class={['flat copy', { ok: said === 'Copied', bad: said === 'Not copied' }]} bind:this={button} onclick={copy}>
  <Icon name={said === 'Copied' ? 'check' : 'copy'} /><span class="word">{said || 'Copy'}</span><span class="sr">{` ${what}`}</span>
</button>
<span class="sr" role="status">{said ? `${said}: ${what}` : ''}</span>

<style>
  .copy { display: inline-flex; align-items: center; gap: var(--sp2); flex: none; padding-inline: var(--sp2); font-size: var(--s13); overflow-wrap: normal; }
  .copy:not(.ok, .bad) { color: var(--gold); }
  /* "Copied" and "Copy" take the same room, so nothing beside it moves. */
  .word { min-width: 3.1rem; text-align: left; }
</style>
