<script lang="ts" generics="T">
  import type { Query } from '../lib/query.svelte.ts';
  import CodeView from './CodeView.svelte';
  import Disclosure from './Disclosure.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';
  /** The way from a friendly view to the exact text behind it. Built only when it is opened. */
  let { what, caption, data, query }: {
    what: 'record' | 'text';
    caption: string;
    data: unknown;
    /** Where `data` came from. When that cannot be read again, the exact text is not shown. */
    query: Query<T> | null;
  } = $props();
  let open = $state(false);
  const text = $derived(open ? (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) : '');
</script>

<Disclosure title={open ? `Hide exact ${what}` : `Show exact ${what}`} bind:open>
  {#if open}
    <QueryView {query} what="the {what}" exact>
      {#snippet skeleton()}<Skeleton shape="lines" count={6} />{/snippet}
      {#snippet children(_data)}<CodeView {text} {caption} what="the exact {what}" language={typeof data === 'string' ? 'text' : 'json'} />{/snippet}
    </QueryView>
  {/if}
</Disclosure>
