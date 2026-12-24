<script lang="ts">
  import Disclosure from '../components/Disclosure.svelte';
  import Exact from '../components/Exact.svelte';
  import Facts from '../components/Facts.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import { dateTime, label } from '../lib/copy.ts';
  import { matches } from '../lib/domain.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { eventsQuery } from '../lib/resources.ts';
  import { router } from '../lib/router.svelte.ts';
  import { aboutOf, eventFacts, who } from '../lib/facts.ts';
  import { useTitles } from '../lib/titles.svelte.ts';

  let { slug }: { slug: string } = $props();
  const PAGE = 50;
  const events = useQuery(() => eventsQuery(slug));
  const q = $derived(router.route.params['q'] ?? '');
  const type = $derived(router.route.params['type'] ?? '');
  const types = $derived([...new Set((events.current?.data ?? []).map((e) => e.type))].sort((a, b) => label(a).localeCompare(label(b))));
  const rows = $derived((events.current?.data ?? []).filter((e) => (!type || e.type === type) && (!q.trim() || matches(q, label(e.type), aboutOf(e, titles.current), JSON.stringify(e)))));
  let shown = $state(PAGE);

  const titles = useTitles(() => slug);
  const clear = (): void => router.setParams({ q: '', type: '' });
</script>

<section class="panel" aria-label="History">
  <p class="dim">Everything that happened, newest first. Nothing here can be edited.</p>
  <div class="row filters">
    <input type="search" aria-label="Search the history" placeholder="Search the history" value={q} oninput={(e) => router.setParams({ q: e.currentTarget.value })} />
    <select aria-label="What happened" value={type} onchange={(e) => router.setParams({ type: e.currentTarget.value })}>
      <option value="">Everything</option>{#each types as t (t)}<option value={t}>{label(t)}</option>{/each}
    </select>
  </div>
  <QueryView query={events.current} what="the history">
    {#snippet skeleton()}<Skeleton shape="lines" count={12} />{/snippet}
    {#snippet children(all)}
      <div class="audit">
        {#each rows.slice(0, shown) as e (e.event_id)}
          <Disclosure>
            {#snippet title()}
              <span class="event"><span><strong>{label(e.type)}</strong>{aboutOf(e, titles.current) ? `: ${aboutOf(e, titles.current)}` : ''}</span><span class="dim by">{who(e.actor, e.source)}</span><time datetime={e.created_at}>{dateTime(e.created_at)}</time></span>
            {/snippet}
            <div class="well stack">
              <Facts rows={eventFacts(e, titles.current)} />
              <Exact what="record" caption="This entry, exactly as Deliver stored it" data={e} />
            </div>
          </Disclosure>
        {:else}
          <div class="spread">{all.length ? 'Nothing matches your search.' : 'Nothing has happened yet.'}{#if all.length}<button onclick={clear}>Show everything</button>{/if}</div>
        {/each}
      </div>
      {#if rows.length > shown}<button onclick={() => (shown += PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length}</button>{/if}
    {/snippet}
  </QueryView>
</section>

<style>
  .filters select { flex: 1 1 116px; }
  .filters input { flex: 2 1 156px; }
  @container app (max-width: 23rem) { .filters select, .filters input { flex: 1 1 100%; } }
  .audit { border-top: 1px solid var(--line); padding-top: var(--sp1); }
  .event { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--sp3); }
  .by { font-size: var(--s12); }
  time { font: var(--s11)/1.6 var(--mono); color: var(--dim); }
  @media (min-width: 768px) { time { margin-left: auto; } }
</style>
