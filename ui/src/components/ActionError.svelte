<script lang="ts">
  import { slide } from 'svelte/transition';
  import { ms } from '../lib/motion.ts';
  import { updates } from '../lib/updates.svelte.ts';
  import type { Submission } from '../lib/submission.svelte.ts';

  /** Why the last write failed, inside the dialog that sent it. */
  let { submission, problem = '' }: { submission: Submission; problem?: string } = $props();

  // Each write shows its result here. While it has none, a new version of the page has to wait: the key
  // that makes "try again" safe is only in this page. Closing the dialog gives up trying again.
  const unfinished = $derived(submission.busy || submission.error?.code === 'UNKNOWN_OUTCOME');
  $effect(() => (unfinished ? updates.hold() : undefined));

  const text = $derived.by(() => {
    if (problem) return problem;
    const e = submission.error;
    if (!e) return '';
    if (e.code === 'UNKNOWN_OUTCOME') return 'The connection dropped, so we don’t know yet if this was saved. Trying again is safe: it counts only once.';
    if (e.code === 'NETWORK') return 'You are offline. Nothing was sent. Try again when the connection is back.';
    return `${e.message} Nothing was changed.`;
  });
</script>

{#if text}<p role="alert" class="bad" transition:slide={{ duration: ms('fast') }}>{text}</p>{/if}
