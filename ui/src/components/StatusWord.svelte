<script lang="ts">
  import { client } from '../lib/client.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import Icon from './Icon.svelte';
  const word = $derived(notice.shown?.endsWith('ing') ? `${notice.shown}…` : notice.shown);
  /** Empty while everything works. Its room is always there, so the name beside it never moves. */
</script>

<span class="slot">
  {#if notice.shown}
    <button class="flat" aria-haspopup="dialog" aria-label={word} title="Connection: {notice.shown}. Press to see what it means." onclick={() => (overlay.current = 'connection')}><span class="word">{word}</span><span class="sign"><Icon name="attention" /></span></button>
  {:else if client.extras}<client.extras.SlotBadge />{/if}
</span>

<style>
  .slot { flex: none; width: 5.75rem; min-height: 44px; display: flex; align-items: center; justify-content: flex-end; }
  .sign { display: none; }
  /* Very large text: a sign instead of the word, so the project keeps its name. The message says the word. */
  @container app (max-width: 18rem) { .slot { width: 44px; } .word { display: none; } .sign { display: grid; } }
  /* The same in the side bar of a wide screen, which does not grow with the text. */
  @media (min-width: 1024px) {
    @container app (max-width: 50rem) { .slot { width: 44px; } .word { display: none; } .sign { display: grid; } }
  }
  button { padding: var(--sp1); font-size: var(--s12); color: var(--gold); white-space: nowrap; }
</style>
