<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Act } from '../lib/act.svelte.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import Answer from './Answer.svelte';
  import Dialog from './Dialog.svelte';
  /** A window for a decision that takes words with it. */
  let { act, title, ask, optional = false, words = $bindable(''), stopped = '', send, danger = false, back, onsend, onclose, children }: {
    act: Act;
    title: string;
    /** The question above the field. */
    ask: string;
    optional?: boolean;
    words?: string;
    /** Why this can not be sent any more. */
    stopped?: string;
    send: string;
    danger?: boolean;
    back: string;
    /** True when it was saved. */
    onsend: (words: string) => Promise<boolean>;
    onclose: () => void;
    children?: Snippet;
  } = $props();
  let empty = $state(false);
  let field: HTMLTextAreaElement;
  const id = $props.id();
  async function submit(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    empty = !optional && !words.trim();
    if (empty) field.focus();
    // Refused: the page behind says why and shows how it is now. The words are kept.
    else if ((await onsend(words.trim())) || (act.error && !act.unknown)) onclose();
  }
</script>

<Dialog {title} {onclose} busy={act.busy} dirty={words.trim() !== ''}>
  {@render children?.()}
  <form onsubmit={submit} novalidate>
    <label for="{id}-words">{ask}</label>
    <textarea id="{id}-words" maxlength="2000" bind:this={field} value={words} oninput={(e) => { words = e.currentTarget.value; empty = false; }} readonly={act.busy || act.unknown} aria-invalid={empty} aria-describedby={empty ? `${id}-empty` : undefined}></textarea>
    {#if empty}<p class="bad" id="{id}-empty" role="alert">Silence says nothing. Write a few words.</p>{/if}
    {#if stopped}<p class="gold" role="alert">{stopped}</p>{/if}
    <Answer {act} onsent={onclose} />
    {#if !connection.canWrite}<p class="dim">You are out of reach. It can go when you are back.</p>{/if}
    <div class="acts"><button class={{ stop: danger, primary: !danger }} disabled={!act.ready || stopped !== ''}>{act.busy ? 'On its way…' : send}</button><button type="button" class="flat" disabled={act.busy} onclick={onclose}>{back}</button></div>
  </form>
</Dialog>

<style>
  form { display: grid; gap: 10px; }
  .acts { margin-top: 6px; }
</style>
