<script lang="ts">
  import { tokenize } from '../lib/highlight.ts';
  import type { Language } from '../lib/highlight.ts';
  import { marksText, splitLines } from '../lib/marks.ts';
  import { folded } from '../lib/preview.ts';
  import CopyButton from './CopyButton.svelte';
  import Info from './Info.svelte';
  import Marked from './Marked.svelte';

  /** Exact text: lines keep their length and scroll sideways inside this box, never the page. */
  let { text, caption, what, note = '', language = 'json', open = $bindable(false) }: {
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
  } = $props();
  const lines = $derived(tokenize(text, language));
  const foldable = $derived(folded(lines.length) < lines.length);
  const shown = $derived(foldable && !open ? lines.slice(0, folded(lines.length)) : lines);

  const pieces = $derived(splitLines(shown));
  const marks = $derived(marksText(text));

  let box: HTMLElement;
  let wide = $state(false);
  // Only a box that scrolls is a stop for the keyboard. Text size and screen width both change that.
  $effect(() => {
    void shown;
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
  {#if marks}<p class="note">{note ? 'This part' : 'This text'} has {marks.what}{marks.where && `, ${marks.where}`}.{marks.only && ` ${marks.only}.`}{#each marks.kinds as id (id)}<Info {id} />{/each}</p>{/if}
  <div class="box" role="group" aria-label={caption} bind:this={box} style:--digits="{String(lines.length).length}ch">
    <pre class={{ single: lines.length === 1 }}>{#each pieces as line, i (i)}<span class="line"><Marked pieces={line} />{'\n'}</span>{/each}</pre>
  </div>
  {#if wide}<p class="hint">Some lines are longer than this box. Scroll sideways to read them.</p>{/if}
  {#if foldable}<button type="button" class="flat more" aria-expanded={open} onclick={() => (open = !open)}>{open ? 'Show fewer lines' : note ? `Show the first ${lines.length} lines` : `Show all ${lines.length} lines`}</button>{/if}
</figure>

<style>
  figure { position: relative; margin: 0; border: 1px solid var(--line); border-radius: 8px; background: var(--code); overflow: hidden; display: grid; grid-template-columns: minmax(0, 1fr); }
  figcaption { display: flex; align-items: center; justify-content: space-between; gap: var(--sp2); padding: var(--sp1) var(--sp1) var(--sp1) var(--sp3); border-bottom: 1px solid var(--line); font-size: var(--s13); color: var(--bone); }
  .box { overflow: auto; max-height: min(60dvh, 32rem); overscroll-behavior-x: contain; }
  pre { width: max-content; min-width: 100%; padding: var(--sp2) 0; counter-reset: line; font: var(--s13)/1.65 var(--mono); white-space: pre; tab-size: 2; color: var(--ink); }
  pre :global(span) { overflow-wrap: normal; }
  .line { display: block; direction: ltr; unicode-bidi: isolate; padding-right: var(--sp4); counter-increment: line; }
  /* The numbers stay at the edge while a line moves under them. They are not part of the text. */
  .line::before {
    content: counter(line) / ""; position: sticky; left: 0; display: inline-block; width: calc(var(--digits) + var(--sp5)); padding-right: var(--sp3); margin-right: var(--sp1);
    text-align: right; color: var(--quiet); background: var(--code); user-select: none;
  }
  .single .line { padding-left: var(--sp3); }
  .single .line::before { display: none; }
  @container app (max-width: 18rem) { .line::before { width: calc(var(--digits) + var(--sp3)); padding-right: var(--sp1); } }
  .note { padding: var(--sp2) var(--sp3); border-bottom: 1px solid var(--line); font-size: var(--s13); color: var(--gold); }
  .hint { padding: var(--sp2) var(--sp3); border-top: 1px solid var(--line); font-size: var(--s12); color: var(--dim); }
  .more { border-radius: 0; border-top: 1px solid var(--line); color: var(--gold); }
  @container app (max-width: 18rem) { figcaption { flex-wrap: wrap; } }
</style>
