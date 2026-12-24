<script lang="ts">
  import { MARKS } from '../lib/glossary.ts';
  import { splitMarks } from '../lib/marks.ts';
  import type { Piece } from '../lib/marks.ts';

  /** Text from somebody else, with a visible mark wherever it looks different from what a program
   *  reads. Only marks are added: the characters stay in the page, so what is selected and copied is
   *  exact. Each mark is a box of its own, so nothing in it can turn the text around it. */
  let { text = '', pieces: cut }: { text?: string; /** The text cut at its marks and coloured already. */ pieces?: Piece[] } = $props();
  const pieces = $derived(cut ?? splitMarks([{ text, paint: 'plain' }]));
</script>

{#each pieces as { text, paint, mark }, i (i)}{#if mark}<span class={['seen', mark.kind]} role="img" aria-label={mark.title} title={mark.title} data-word="{MARKS[mark.kind].word}{mark.count > 1 ? ` ×${mark.count}` : ''}"><span>{text}</span></span>{:else if paint === 'plain'}{text}{:else}<span class={paint}>{text}</span>{/if}{/each}

<style>
  .seen { display: inline-block; unicode-bidi: isolate; direction: ltr; margin-inline: 1px; border: 1px solid var(--gold); border-radius: 4px; color: var(--gold); background: var(--wash); white-space: nowrap; }
  .seen:not(.letter) { padding-inline: 4px; font: 500 .85em/1.35 var(--sans); }
  .seen:not(.letter)::before { content: attr(data-word); }
  .seen:not(.letter) > span { font-size: 0; }
  /* Letters can be many, and somebody else chose them. They break like any long word, inside their frame. */
  .letter { max-width: 100%; padding-inline: 1px; line-height: 1.25; border-style: dashed; white-space: normal; overflow-wrap: anywhere; }
  .key { color: var(--code-key); }
  .string { color: var(--code-string); }
  .number { color: var(--code-number); }
  .word { color: var(--code-word); }
  .mark { color: var(--code-mark); }
  /* A quoted text in another direction cannot change places with the one after it. */
  .key, .string { unicode-bidi: isolate; }
</style>
