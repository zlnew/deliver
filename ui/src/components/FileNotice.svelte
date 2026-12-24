<script lang="ts">
  import { marksText } from '../lib/marks.ts';
  import { onlyPart } from '../lib/pages.ts';
  import { previewOf } from '../lib/preview.ts';
  import type { Shown } from '../lib/preview.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { wholeFileQuery } from '../lib/resources.ts';
  import type { SubmittedFile } from '../lib/types.ts';

  /** Beside the button that decides about a file: what of it nobody sees yet, and what looks
   *  different from what a program reads. Says nothing when there is nothing to say. */
  let { slug, file, shown, page, disabled, onall }: { slug: string; file: SubmittedFile; shown: Shown; /** Which page of it. */ page: number; /** While a decision is being saved, nothing leads away from it. */ disabled: boolean; onall: () => void } = $props();
  const whole = useQuery(() => (shown === 'all' && previewOf(file, 'part', 0).cut ? wholeFileQuery(slug, file) : null));
  const seen = $derived(previewOf(file, shown, page, whole.current?.data));
  function all(): void {
    if (whole.current?.error) void whole.current.refresh();
    onall();
  }
</script>

{#if !seen.complete || seen.marks}
  <div class="beside">
    {#if !seen.complete}
      <p><strong class="gold">{onlyPart(seen.on, seen.total)}</strong> <button type="button" class="flat link" {disabled} onclick={all}>{!seen.open ? 'See all lines' : seen.total === 1 ? 'See the other parts' : 'See the other lines'}</button></p>
    {/if}
    {#if seen.marks}<p><strong class="gold">{seen.cut ? marksText(seen.marks, `The first ${seen.here.toLocaleString()} lines have`, 'They also have', false) : marksText(seen.marks, 'This file has', 'It also has', false)}</strong> All are marked in the text.</p>{/if}
  </div>
{/if}

<style>
  .beside { flex: 1 1 100%; display: grid; gap: var(--sp1); }
  /* A full-size button that does not make its line taller. */
  button { margin-block: calc(-1 * var(--sp3)); padding-inline: 0; }
</style>
