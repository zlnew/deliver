<script lang="ts">
  import { previewOf } from '../lib/preview.ts';
  import type { Shown } from '../lib/preview.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { wholeFileQuery } from '../lib/resources.ts';
  import type { SubmittedFile } from '../lib/types.ts';

  /** Beside the button that decides about a file: what of it nobody sees yet, and what looks
   *  different from what a program reads. Says nothing when there is nothing to say. */
  let { slug, file, shown, disabled, onall }: { slug: string; file: SubmittedFile; shown: Shown; /** While a decision is being saved, nothing leads away from it. */ disabled: boolean; onall: () => void } = $props();
  const whole = useQuery(() => (shown === 'all' && previewOf(file, 'part').cut ? wholeFileQuery(slug, file) : null));
  const seen = $derived(previewOf(file, shown, whole.current?.data));
  function all(): void {
    if (whole.current?.error) void whole.current.refresh();
    onall();
  }
</script>

{#if seen.visible < seen.total || seen.marks}
  <div class="beside">
    {#if seen.visible < seen.total}
      <p><strong class="gold">Only the first {seen.visible.toLocaleString()} of {seen.total.toLocaleString()} lines are shown.</strong> <button type="button" class="flat link" {disabled} onclick={all}>See all lines</button></p>
    {/if}
    {#if seen.marks}<p><strong class="gold">{seen.cut ? `The first ${seen.here.toLocaleString()} lines have` : 'This file has'} {seen.marks.what}.</strong> {seen.marks.only || 'They are marked'} in the text.</p>{/if}
  </div>
{/if}

<style>
  .beside { flex: 1 1 100%; display: grid; gap: var(--sp1); }
  /* A full-size button that does not make its line taller. */
  button { margin-block: calc(-1 * var(--sp3)); padding-inline: 0; }
</style>
