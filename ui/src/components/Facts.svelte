<script lang="ts">
  import type { Fact } from '../lib/facts.ts';
  import { short } from '../lib/copy.ts';
  import CopyButton from './CopyButton.svelte';
  import Info from './Info.svelte';
  import Key from './Key.svelte';
  import Marked from './Marked.svelte';
  import Stamp from './Stamp.svelte';
  /** Labelled rows: what it is, then its value. */
  let { rows }: { rows: Fact[] } = $props();
  /** An address may break after a slash, and nowhere else unless it has to. */
  const parts = (address: string): string[] => address.split(/(?<=\/)(?=[^/])/);
</script>

<div class="wrap"><dl>
  {#each rows as f (f.name)}
    <div>
      <dt>{f.name}{#if f.term}<Info id={f.term} />{/if}</dt>
      <dd>
        {#if f.stamp}<Stamp code={f.stamp} />{/if}
        {#if f.text}{#if f.marked}<bdi><Marked text={f.text} /></bdi>{:else}<span>{f.text}</span>{/if}{/if}
        {#if f.key}<Key code={f.key} />{/if}
        {#if f.address}<span class="value"><bdi class="mono" data-key>{#each parts(f.address) as part, i (i)}<Marked text={part} /><wbr />{/each}</bdi><CopyButton text={f.address} what={f.copies ?? f.name.toLowerCase()} />{#if f.open}<a class="link" href={f.address} target="_blank" rel="noopener noreferrer">Open<span class="sr"> the file in a new tab</span></a>{/if}</span>{/if}
        {#if f.hash}<span class="value"><span class="mono hash" data-key>{short(f.hash)}</span><CopyButton text={f.hash} what={f.name.toLowerCase()} /></span>{/if}
        {#if f.note}<span class="note">{f.note}</span>{/if}
      </dd>
    </div>
  {/each}
</dl></div>

<style>
  .wrap { container: facts / inline-size; }
  dl { margin: 0; display: grid; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  dl > div { display: grid; gap: 0 var(--sp4); }
  dt { color: var(--dim); font-size: var(--s13); line-height: 1.5rem; }
  dd { margin: 0; display: grid; justify-items: start; gap: 2px; line-height: 1.5rem; }
  .value { position: relative; display: flex; align-items: center; gap: var(--sp2); width: 100%; }
  /* A full-size button that does not make its row taller than the text. */
  .value :global(.copy), .link { margin-block: calc(-1 * var(--sp3)); }
  .mono { font-size: var(--s13); color: var(--bone); }
  .link { flex: none; font-size: var(--s13); min-width: 44px; justify-content: center; }
  .hash { white-space: nowrap; }
  .note { font-size: var(--s13); color: var(--dim); }
  @container facts (min-width: 26rem) { dl > div { grid-template-columns: 10rem minmax(0, 1fr); } }
</style>
