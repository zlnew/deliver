<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Act } from '../lib/act.svelte.ts';
  import Answer from './Answer.svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import Yes from './Yes.svelte';
  /** All that somebody can decide, after one press. The yes is held. Each other way leads to a window of its own. */
  let { act, title, of, press, hold, note, ready, unread = false, stopped = '', ways, onyes, onclose, children }: {
    act: Act; title: string; of: string; press: string; hold: string; /** What the yes means. */ note: string; ready: boolean; /** What the yes would be about is not on the page. */ unread?: boolean; /** Why nothing can be decided now. */ stopped?: string;
    ways: { name: string; text: string; stop?: boolean; go: () => void }[]; onyes: () => void; onclose: () => void; children?: Snippet;
  } = $props();
</script>

<Dialog {title} {onclose} busy={act.busy}>
  {@render children?.()}
  <Answer {act} onsent={onclose} />
  {#if stopped && !act.unknown}<p class="gold" role="alert">{stopped}</p>{/if}
  <div class="yes"><Yes {of} {press} {hold} disabled={!ready || unread} {onyes} /><p class="dim">{note}</p></div>
  <ul>{#each ways as w (w.name)}<li><button class={['flat', { stop: w.stop }]} disabled={!ready} onclick={w.go}><span><b>{w.name}</b><small>{w.text}</small></span><Icon name="fly" /></button></li>{/each}</ul>
</Dialog>

<style>
  .yes { display: grid; gap: 10px; margin-top: 20px; }
  .yes p { font-size: .9375rem; }
  ul { margin-top: 20px; }
  li button { display: flex; justify-content: space-between; align-items: center; gap: 16px; width: 100%; min-height: 60px; padding: 10px 12px; border-radius: 16px; text-align: left; white-space: normal; }
  li span { display: grid; gap: 2px; }
  small { color: var(--dim); font-weight: 400; }
</style>
