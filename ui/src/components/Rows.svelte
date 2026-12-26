<script lang="ts" generics="T">
  import { tick } from 'svelte';
  import type { Snippet } from 'svelte';
  import { focusTitle } from '../lib/ui.svelte.ts';

  /** A long list starts short and grows when somebody asks. When it changes, the row that somebody is on
   *  or has opened stays, and so does the focus. */
  let { rows, id, first, look = '', label, row }: { rows: T[]; id: (row: T) => string; /** So many at the start. */ first: number; /** The class of the list. */ look?: string; label?: string; row: Snippet<[T, number]> } = $props();
  const STEP = 20;
  let extra = $state(0);
  let on = $state<string | null>(null);
  /** Replaced as a whole when it changes. */
  let opened = $state.raw(new Set<string>());
  const shown = $derived(rows.filter((r, i) => i < first + extra || id(r) === on || opened.has(id(r))));
  const rest = $derived(rows.length - shown.length);

  let list: HTMLElement;
  let held: HTMLElement | null = null;
  let place = 0;
  const TARGET = 'a, button, summary';
  const rowOf = (e: Event): HTMLElement | null => (e.target as Element).closest<HTMLElement>('[data-row]');
  const nested = (e: Event): boolean => rowOf(e)?.parentElement !== list;
  function focusin(e: FocusEvent): void {
    if (nested(e)) return;
    held = e.target as HTMLElement;
    const at = rowOf(e)!;
    on = at.dataset['row']!;
    place = [...list.children].indexOf(at);
  }
  function focusout(e: FocusEvent): void {
    const from = e.target as HTMLElement;
    // A row that is moved or taken away loses the focus too. That is not somebody who leaves.
    queueMicrotask(() => { if (from === held && from.isConnected && document.activeElement !== from) held = null; });
  }
  function toggle(e: Event): void {
    if (nested(e)) return;
    const row = rowOf(e)!.dataset['row']!;
    opened = new Set((e.target as HTMLDetailsElement).open ? [...opened, row] : [...opened].filter((r) => r !== row));
  }
  $effect(() => {
    void shown;
    if (!held || document.activeElement === held) return;
    if (held.isConnected) held.focus({ preventScroll: true });
    else {
      const next = [...list.children].slice(0, place + 1).findLast((e) => e.matches('[data-row]'))?.querySelector<HTMLElement>(TARGET);
      held = null;
      if (next) next.focus({ preventScroll: true });
      else void focusTitle();
    }
  });
  // The whole list is gone, and with it the row that had the focus.
  $effect(() => () => {
    if (held) void tick().then(() => { if (document.activeElement === document.body) void focusTitle(); });
  });

  async function more(): Promise<void> {
    const before = new Set(shown.map(id));
    extra += STEP;
    await tick();
    [...list.children].find((e) => e instanceof HTMLElement && e.dataset['row'] && !before.has(e.dataset['row']))?.querySelector<HTMLElement>(TARGET)?.focus({ preventScroll: true });
  }
</script>

<ul class={look} aria-label={label} bind:this={list} onfocusin={focusin} onfocusout={focusout} ontogglecapture={toggle}>
  {#each shown as r, i (id(r))}<li data-row={id(r)}>{@render row(r, i)}</li>{/each}
  {#if rest > 0}<li class="more"><button onclick={more}>Look deeper, {Math.min(STEP, rest)} more</button><span>{shown.length.toLocaleString()} of {rows.length.toLocaleString()}</span></li>{/if}
</ul>
