<script lang="ts">
  import { tick } from 'svelte';
  import { displayName } from '../lib/filename.ts';
  import type { Language } from '../lib/highlight.ts';
  import { marksText } from '../lib/marks.ts';
  import { drawPage, placeOf } from '../lib/pages.ts';
  import type { Query } from '../lib/query.svelte.ts';
  import type { Reading } from '../lib/reading.svelte.ts';
  import type { SubmittedFile, WholeFile } from '../lib/types.ts';
  import Marked from './Marked.svelte';
  import Place from './Place.svelte';

  /** The work itself: which version it is, and what is in it. The text is shown as text. It is never
   *  rendered or run. A long one is drawn page by page, so no text can stop the browser. */
  let { file, uri, reading, whole }: { file: SubmittedFile; uri: string; reading: Reading; whole: Query<WholeFile> | null } = $props();
  const language = $derived<Language>(file.media_type === 'application/json' ? 'json' : /typescript|javascript|rust|python|sql/.test(file.media_type) ? 'code' : file.media_type === 'text/markdown' ? 'text' : 'plain');
  const rows = $derived(drawPage(reading.lines, reading.on, language));
  /** The end of a part is not the end of its line. */
  const ends = $derived(!reading.on.part || reading.on.part.n === reading.on.part.of);
  const size = $derived(file.size_bytes === null ? '' : file.size_bytes < 1024 ? `${file.size_bytes} bytes` : file.size_bytes < 1048576 ? `${Math.round(file.size_bytes / 1024)} KB` : `${(file.size_bytes / 1048576).toFixed(1)} MB`);

  let box = $state<HTMLElement>();
  let line = $state<number | null>(null);
  let problem = $state('');
  async function turn(to: number): Promise<void> {
    line = null;
    reading.page = to;
    await tick();
    box?.scrollTo(0, 0);
    // At the first and the last page one of the two buttons has nothing to do any more.
    if (document.activeElement === document.body) box?.focus();
  }
  function fold(): void {
    reading.open = !reading.open;
    void turn(0);
  }
  async function goTo(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const n = Number((e.currentTarget as HTMLFormElement).querySelector('input')!.value || NaN);
    problem = Number.isInteger(n) && n > 0 && n <= reading.lines.length ? '' : `Write a number from 1 to ${reading.lines.length.toLocaleString()}.`;
    if (problem) return;
    reading.page = reading.pages.findIndex((p) => p.to >= n);
    line = n;
    await tick();
    box?.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
    box?.focus({ preventScroll: true });
  }
</script>

<dl class="facts">
  <div><dt>Name</dt><dd><Marked text={displayName(uri)} />{#if size}<small>, {size}{#if file.lines !== null}, {file.lines.toLocaleString()} {file.lines === 1 ? 'line' : 'lines'}{/if}</small>{/if}</dd></div>
  <div><dt>Spectrum, no other work has the same</dt><dd class="mono">{file.artifact_hash}</dd></div>
  <div><dt>Where it is</dt><dd><Place {uri} /></dd></div>
</dl>
{#if file.text === null}<p class="dim gap">No copy of it is here. Only its spectrum is known. Look at it where it is.</p>
{:else}
  {#if reading.differs}<p class="gap" role="alert"><b class="bad">This is not the work that was handed in.</b> The copy below has another spectrum. Give it no light. Ask for a new launch.</p>
  {:else}<p class="gap dim">What you see below has exactly this spectrum.</p>{/if}
  {#if reading.marks}<p class="gold gap">{marksText(reading.marks, reading.cut ? 'This part has' : 'This text has', 'It also has')} All are marked.</p>{/if}
  <!-- It can scroll in both ways, so the keyboard has to reach it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="box" tabindex="0" role="group" aria-label="The text of the work" bind:this={box} style:--digits="{String(reading.total).length}ch" style:--before={reading.on.from}>
    <pre>{#each rows as row, i (i)}<span class={['line', { at: line === reading.on.from + i + 1 }]}><Marked pieces={row} />{ends ? '\n' : ''}</span>{/each}</pre>
  </div>
  <div class="acts">
    {#if reading.foldable}<button aria-expanded={reading.open} onclick={fold}>{reading.open ? 'Look from afar' : `Look closer, all ${reading.total.toLocaleString()} lines`}</button>{/if}
    {#if reading.pages.length > 1}
      <button disabled={reading.at === 0} onclick={() => turn(reading.at - 1)}>Fly back</button><button disabled={reading.at === reading.pages.length - 1} onclick={() => turn(reading.at + 1)}>Fly on</button>
      <form class="acts" onsubmit={goTo} novalidate><label>Line <input inputmode="numeric" autocomplete="off" aria-invalid={problem !== ''} /></label><button>Go</button></form>
    {/if}
    <small role="status">{placeOf(reading.on, reading.total)}{line ? `. You are at line ${line.toLocaleString()}` : ''}</small>
  </div>
  {#if problem}<p class="bad" role="alert">{problem}</p>{/if}
  {#if reading.open && reading.cut}
    {#if whole?.error}<p role="alert" class="gap">The rest did not reach you. {whole.error.message} <button onclick={() => whole.refresh()}>Look again</button></p>{:else}<p class="dim gap" aria-busy="true">The rest is on its way…</p>{/if}
  {/if}
{/if}

<style>
  .gap { margin-top: 14px; }
  .box { overflow: auto; max-height: min(60vh, 32rem); margin: 14px 0 10px; border: 0; border-left: 1px solid var(--edge); background: linear-gradient(90deg, #0f0f0d, transparent); }
  pre { width: max-content; min-width: 100%; margin: 0; padding: 10px 0; border-radius: 0; background: none; overflow: visible; counter-reset: line var(--before); font: .8125rem/1.65 var(--mono); white-space: pre; tab-size: 2; }
  pre :global(span) { overflow-wrap: normal; }
  .line { display: block; direction: ltr; unicode-bidi: isolate; padding-right: 20px; counter-increment: line; }
  /* The numbers stay at the edge while a line moves under them. They are not part of the text. */
  .line::before { content: counter(line) / ""; position: sticky; left: 0; display: inline-block; width: calc(var(--digits) + 26px); padding-right: 12px; margin-right: 6px; text-align: right; color: var(--dim); background: #0e0e0c; user-select: none; }
  .at { background: var(--veil); outline: 1px solid var(--gold); outline-offset: -1px; }
  label { font-size: .9375rem; }
  input { width: 6rem !important; }
</style>
