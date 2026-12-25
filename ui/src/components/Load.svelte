<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AnyQuery } from '../lib/query.svelte.ts';
  /** What a page shows until everything it needs is there. */
  let { of, children }: { of: (AnyQuery | null)[]; children: Snippet } = $props();
  const failed = $derived(of.filter((q) => q?.error && q.data === undefined));
</script>

{#if failed.length}
  <p class="calm" role="alert">This did not load. {failed[0]!.error!.message}</p>
  <p class="calm"><button class="primary" disabled={failed.some((q) => q!.fetching)} onclick={() => failed.forEach((q) => q!.refresh())}>Try again</button></p>
{:else if of.every((q) => q?.data !== undefined)}{@render children()}
{:else if of.some((q) => q?.slow)}<p class="calm" aria-busy="true">Loading…</p>{/if}
