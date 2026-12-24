<script lang="ts">
  import Dialog from '../components/Dialog.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import Facts from '../components/Facts.svelte';
  import Key from '../components/Key.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import { dateTime } from '../lib/copy.ts';
  import { matches } from '../lib/domain.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { refQuery, refsQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';

  let { slug }: { slug: string } = $props();
  const refs = useQuery(() => refsQuery(slug));
  const q = $derived(router.route.params['q'] ?? '');
  const rows = $derived((refs.current?.data ?? []).filter((r) => matches(q, r.ref_key, r.title, r.uri, r.version)));
  const openKey = $derived(router.route.path[1] ?? null);
  const opened = useQuery(() => (openKey ? refQuery(slug, openKey) : null));
  const close = (): void => router.back(href(slug, 'specs', ['references'], router.route.params));
</script>

<section class="panel" aria-label="References">
  <p class="dim">Source documents that the specs are based on, for example a company policy.</p>
  <input type="search" aria-label="Search references" placeholder="Search references" value={q} oninput={(e) => router.setParams({ q: e.currentTarget.value })} />
  <QueryView query={refs.current} what="references">
    {#snippet skeleton()}<Skeleton shape="rows" count={2} />{/snippet}
    {#snippet children(all)}
      <ul class="cards">
        {#each rows as r (r.ref_key)}
          <li>
            <a href={href(slug, 'specs', ['references', r.ref_key], router.route.params)} onpointerenter={() => queries.prefetch(refQuery(slug, r.ref_key))}>
              <strong>{r.title}</strong><span class="dim about"><Key code={r.ref_key} /> · version {r.version}</span>
            </a>
          </li>
        {:else}
          <li class="empty spread">
            {#if all.length}Nothing matches your search.<button onclick={() => router.setParams({ q: '' })}>Show all</button>{:else}No source documents yet. They appear when a spec cites one.{/if}
          </li>
        {/each}
      </ul>
    {/snippet}
  </QueryView>
</section>

{#if openKey}
  <Dialog title={opened.current?.data?.title ?? refs.current?.data?.find((r) => r.ref_key === openKey)?.title ?? 'Reference'} onclose={close}>
    <QueryView query={opened.current} what="this reference">
      {#snippet skeleton()}<div class="well"><Skeleton shape="lines" count={4} /></div>{/snippet}
      {#snippet children(r)}
        <div class="well">
          <Facts rows={[
            { name: 'Document', text: r.title, key: r.ref_key },
            { name: 'Version', text: r.version },
            { name: 'Added', text: `${dateTime(r.created_at)}, by ${r.created_by}` },
            ...(r.uri ? [{ name: 'Address of the document', address: r.uri }] : []),
            { name: 'Fingerprint of the document', hash: r.sha256, term: 'fingerprint', note: 'It proves which document was used.' },
          ]} />
          <div class="more">
            <Disclosure title="Read the first part" open><p class="excerpt">{r.text_excerpt ?? 'No text was saved for this document. Ask the person who added it for a copy.'}</p></Disclosure>
          </div>
        </div>
      {/snippet}
    </QueryView>
  </Dialog>
{/if}

<style>
  li + li { border-top: 1px solid var(--line); }
  a { display: grid; gap: var(--sp1); padding: var(--sp3) var(--sp4); }
  a:hover { background: var(--raised); }
  .more { margin-top: var(--sp2); border-top: 1px solid var(--line); }
  .about { font-size: var(--s12); }
  .excerpt { white-space: pre-line; }
</style>
