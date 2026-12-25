<script lang="ts">
  import { tick } from 'svelte';
  import type { Language } from '../lib/highlight.ts';
  import { marksText } from '../lib/marks.ts';
  import { drawPage, placeOf } from '../lib/pages.ts';
  import type { Page } from '../lib/pages.ts';
  import { lookAt, pageAt } from '../lib/preview.ts';
  import CopyButton from './CopyButton.svelte';
  import Info from './Info.svelte';
  import Marked from './Marked.svelte';

  /** Exact text: lines keep their length and scroll sideways inside this box, never the page. A long
   *  text is drawn page by page, so no text can stop the browser. Copying always gives all of it. */
  let { text, caption, what, note = '', language = 'json', total, open = $bindable(false), page = $bindable(0) }: {
    text: string;
    /** Says in plain words what this is. */
    caption: string;
    /** Completes "Copy …". */
    what: string;
    /** For a part of a longer text: how much of it is here. */
    note?: string;
    language?: Language;
    /** All lines of `text` are shown, not only the first few. */
    open?: boolean;
    /** Lines of the whole, when `text` is a part of it. */
    total?: number;
    /** Which page is on the screen. */
    page?: number;
  } = $props();
  const look = $derived(lookAt(text));
  const count = $derived(look.lines.length);
  const on = $derived(pageAt(look, open, page));
  const rows = $derived(drawPage(look.lines, on, language));
  /** The end of a part is not the end of its line. */
  const ends = $derived(!on.part || on.part.n === on.part.of);
  const paged = $derived(look.all.length > 1 && (open || !look.foldable));
  const index = $derived(Math.min(page, look.all.length - 1));

  /** The line that somebody asked for, on this page. */
  let asked = $state.raw<{ on: Page; line: number } | null>(null);
  const line = $derived(asked?.on === on ? asked.line : null);
  let wanted = $state('');
  let problem = $state('');
  let previous = $state<HTMLButtonElement>();
  let next = $state<HTMLButtonElement>();
  const sizeOf = (p: Page | undefined): string => (!p ? (on.part ? 'part' : 'lines') : p.part ? 'part' : p.to - p.from === 1 ? 'line' : `${(p.to - p.from).toLocaleString()} lines`);

  async function turn(to: number, by: HTMLButtonElement | undefined, other: () => HTMLButtonElement | undefined): Promise<void> {
    asked = null;
    problem = '';
    page = to;
    await tick();
    box.scrollTo(0, 0);
    // At the first and the last page one of the two has nothing to do any more.
    if (by?.disabled) other()?.focus();
  }
  async function goTo(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const n = Number(wanted.replace(/[\s,.]/g, '') || NaN);
    if (!Number.isInteger(n) || n < 1 || n > count) {
      problem = `Write a number from 1 to ${count.toLocaleString()}.`;
      return;
    }
    problem = '';
    page = look.all.findIndex((p) => p.to >= n);
    asked = { on: look.all[page]!, line: n };
    await tick();
    const row = box.querySelector<HTMLElement>('.at');
    if (!row) return;
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', inline: 'start' });
  }

  let box: HTMLElement;
  let wide = $state(false);
  // Only a box that scrolls is a stop for the keyboard. Text size and screen width both change that.
  $effect(() => {
    void rows;
    const measure = (): void => {
      wide = box.scrollWidth > box.clientWidth + 1;
      if (wide || box.scrollHeight > box.clientHeight + 1) box.tabIndex = 0;
      else box.removeAttribute('tabindex');
    };
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    measure();
    return () => watch.disconnect();
  });
</script>

<figure>
  <figcaption><span tabindex="-1">{caption}</span><CopyButton {text} {what} /></figcaption>
  {#if note}<p class="note">{note}</p>{/if}
  {#if look.marks}<p class="note">{marksText(look.marks, note ? 'This part has' : 'This text has', 'It also has')}{#each look.marks.kinds as id (id)}<Info {id} />{/each}</p>{/if}
  <div class="box" role="group" aria-label={caption} bind:this={box} style:--digits="{String(count).length}ch" style:--before={on.from}>
    <pre class={{ single: count === 1 }}>{#each rows as row, i (i)}<span class={['line', { at: line === on.from + i + 1 }]}><Marked pieces={row} />{ends ? '\n' : ''}</span>{/each}</pre>
  </div>
  {#if wide}<p class="hint">Some lines are longer than this box. Scroll sideways to read them.</p>{/if}
  {#if paged}
    <div class="pager">
      <p role="status">{placeOf(on, total ?? count)}{line === null ? '' : `. You are at line ${line.toLocaleString()}.`}</p>
      <div class="turn">
        <button type="button" bind:this={previous} disabled={index === 0} onclick={() => turn(index - 1, previous, () => next)}>Show the previous {sizeOf(look.all[index - 1])}</button>
        <button type="button" bind:this={next} disabled={index === look.all.length - 1} onclick={() => turn(index + 1, next, () => previous)}>Show the next {sizeOf(look.all[index + 1])}</button>
      </div>
      {#if count > 1}
        <form onsubmit={goTo} novalidate>
          <label>Go to line <input inputmode="numeric" autocomplete="off" size="7" bind:value={wanted} aria-invalid={problem !== ''} /></label>
          <button>Go</button>
        </form>
        {#if problem}<p class="bad" role="alert">{problem}</p>{/if}
      {/if}
    </div>
  {/if}
  {#if look.foldable}<button type="button" class="flat more" aria-expanded={open} onclick={() => { open = !open; page = 0; }}>{open ? 'Show fewer lines' : note ? `Show the first ${count} lines` : `Show all ${count.toLocaleString()} lines`}</button>{/if}
</figure>

<style>
  figure { position: relative; margin: 0; border: 1px solid var(--line); border-radius: 8px; background: var(--code); overflow: hidden; display: grid; grid-template-columns: minmax(0, 1fr); }
  figcaption { display: flex; align-items: center; justify-content: space-between; gap: var(--sp2); padding: var(--sp1) var(--sp1) var(--sp1) var(--sp3); border-bottom: 1px solid var(--line); font-size: var(--s13); color: var(--bone); }
  .box { overflow: auto; max-height: min(60dvh, 32rem); overscroll-behavior-x: contain; }
  pre { width: max-content; min-width: 100%; padding: var(--sp2) 0; counter-reset: line var(--before); font: var(--s13)/1.65 var(--mono); white-space: pre; tab-size: 2; color: var(--ink); }
  pre :global(span) { overflow-wrap: normal; }
  .line { display: block; direction: ltr; unicode-bidi: isolate; padding-right: var(--sp4); counter-increment: line; }
  /* The numbers stay at the edge while a line moves under them. They are not part of the text. */
  .line::before {
    content: counter(line) / ""; position: sticky; left: 0; display: inline-block; width: calc(var(--digits) + var(--sp5)); padding-right: var(--sp3); margin-right: var(--sp1);
    text-align: right; color: var(--quiet); background: var(--code); user-select: none;
  }
  .at { background: var(--wash); outline: 2px solid var(--gold); outline-offset: -2px; }
  .single .line { padding-left: var(--sp3); }
  .single .line::before { display: none; }
  @container app (max-width: 18rem) { .line::before { width: calc(var(--digits) + var(--sp3)); padding-right: var(--sp1); } }
  .note { padding: var(--sp2) var(--sp3); border-bottom: 1px solid var(--line); font-size: var(--s13); color: var(--gold); }
  .hint { padding: var(--sp2) var(--sp3); border-top: 1px solid var(--line); font-size: var(--s12); color: var(--dim); }
  .pager { display: grid; gap: var(--sp2); padding: var(--sp2) var(--sp3); border-top: 1px solid var(--line); font-size: var(--s13); }
  .turn, form { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2); }
  .pager input { width: 6.5rem; }
  .more { border-radius: 0; border-top: 1px solid var(--line); color: var(--gold); }
  @container app (max-width: 18rem) { figcaption { flex-wrap: wrap; } }
</style>
