<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import { ms, settle } from '../lib/motion.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { clock } from '../lib/copy.ts';
  import type { Query } from '../lib/query.svelte.ts';
  import OfflineCopy from './OfflineCopy.svelte';

  /**
   * The one way a view shows server data:
   *   no data yet  -> reserved space, then a skeleton after 150 ms
   *   no data, failed -> the cause and Retry
   *   data, refresh failed -> the old data; ConnectionNotice says that it may be out of date
   *   data -> the content
   * `exact` is for text that is shown as the exact one. It is never shown from memory: when it could
   * not be read again, or the connection dropped since, only the cause and Retry are left.
   */
  let { query, what, inline = false, exact = false, skeleton, children }: {
    query: Query<T> | null;
    /** Plain name for messages: "the queue", "tasks". */
    what: string;
    /** Inside a dialog, which covers the message at the top of the page. */
    inline?: boolean;
    exact?: boolean;
    skeleton: Snippet;
    children: Snippet<[T]>;
  } = $props();

  const offline = $derived(query?.error?.code === 'NETWORK');
  const certain = $derived(query != null && !query.error && (connection.canWrite || (query.healthy && (!connection.lost || query.updatedAt >= connection.lostAt))));
  const failed = $derived(query?.error != null || (exact && connection.lost && !query?.fetching));
  function again(): void {
    if (exact && connection.lost) connection.retry();
    void query?.refresh();
  }
</script>

{#if query?.data !== undefined && (!exact || certain)}
  <div class="loaded" in:settle>
    {#if inline && query.error && !offline}
      <div class="stale" role="alert" transition:slide={{ duration: ms('base') }}>
        <div class="spread">
          <p><strong class="bad">Could not refresh {what}.</strong> You see how it was {clock(query.updatedAt)}.</p>
          <button onclick={() => query.refresh()} disabled={query.fetching}>{query.fetching ? 'Trying…' : 'Try again'}</button>
        </div>
      </div>
    {/if}
    {@render children(query.data)}
  </div>
{:else if query && failed}
  {#if offline && !exact}
    <OfflineCopy />
  {:else}
    <section class="panel" role="alert" in:settle>
      <h2>Could not load {what}</h2>
      <p class="dim">{query.error?.message ?? 'The server cannot be reached.'} Nothing was changed.</p>
      <div><button onclick={again} disabled={query.fetching}>{query.fetching ? 'Trying…' : 'Try again'}</button></div>
    </section>
  {/if}
{:else}
  <div class={['waiting', { shown: query?.slow }]} aria-busy="true" data-skeleton={query?.slow ? 'shown' : 'waiting'}>
    <span class="sr">Loading {what}</span>
    <div aria-hidden="true">{@render skeleton()}</div>
  </div>
{/if}

<style>
  .loaded { display: grid; gap: inherit; grid-template-columns: minmax(0, 1fr); }
  .stale { border: 1px solid var(--rim); border-radius: 12px; background: var(--glass); padding: var(--sp3) var(--sp4); }
  .stale .spread { flex-wrap: nowrap; gap: var(--sp3); }
  .stale button { flex: none; }
  .waiting, .waiting > div { display: grid; gap: inherit; grid-template-columns: minmax(0, 1fr); }
  .waiting { opacity: 0; transition: opacity var(--t-base) var(--ease); }
  .waiting.shown { opacity: 1; }
</style>
