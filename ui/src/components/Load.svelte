<script lang="ts">
  import type { Snippet } from 'svelte';
  import { arrive } from '../lib/motion.ts';
  import type { AnyQuery } from '../lib/query.svelte.ts';
  import Far from './Far.svelte';
  /** What a page shows until everything it needs is there. Most times it is there before the page is. */
  let { of, children }: { of: (AnyQuery | null)[]; children: Snippet } = $props();
  const failed = $derived(of.filter((q) => q?.error && q.data === undefined));
  const start = performance.now();
</script>

{#if failed.length}
  <p class="calm" role="alert">This light did not reach you. {failed[0]!.error!.message}</p>
  <p class="calm"><button class="primary" disabled={failed.some((q) => q!.fetching)} onclick={() => failed.forEach((q) => q!.refresh())}>Look again</button></p>
{:else if of.every((q) => q?.data !== undefined)}<div in:arrive>{@render children()}</div>
{:else if of.some((q) => q?.slow)}<Far since={start} />{/if}
