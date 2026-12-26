<script lang="ts">
  import Find from '../components/Find.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import Star from '../components/Star.svelte';
  import Vista from '../components/Vista.svelte';
  import { useQuery } from '../lib/query.svelte.ts';
  import { specsQuery, waitingQuery } from '../lib/resources.ts';
  import { href } from '../lib/router.svelte.ts';
  import { finds, many, starOf } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const specs = useQuery(() => specsQuery(slug));
  const waiting = useQuery(() => waitingQuery(slug));
  const toRead = $derived(new Set(waiting.current?.data?.plans.map((p) => p.spec_key)));
  let find = $state('');
  const KINDS = [
    ['nebula', 'Nebulas', 'Something could be born here. You decide.'], ['dim', 'Rising stars', 'Some light has come. Not all of it.'],
    ['dead', 'Dark stars', 'They wait for the first light.'], ['bright', 'Bright stars', 'Every planet is lit. Nothing is left to believe.'],
    ['faded', 'Faded', 'You gave them no light. They are not erased.'],
  ] as const;
  const all = $derived((specs.current?.data ?? []).map((s) => ({ s, ...starOf(s) })));
  /** All stars together, as one. */
  const whole = $derived(all.filter((x) => !x.draft).reduce((n, x) => ({ done: n.done + x.done, total: n.total + x.total }), { done: 0, total: 0 }));
  const hit = $derived.by(() => {
    const has = finds(find);
    return all.filter(({ s }) => has(s.title, s.spec_key, ...s.reqs.map((r) => r.title))).sort((a, b) => (b.s.approved_at ?? b.s.created_at).localeCompare(a.s.approved_at ?? a.s.created_at));
  });
</script>

<Page title="Stars" lead="A star is a plan. It is born dark, and every signal feeds it. It shines as much as is proven, never more.">
  {#snippet sky()}{#if specs.current?.data}<Vista of="star" lit={whole.total ? whole.done / whole.total : 0} />{/if}{/snippet}
  <Load of={[specs.current]}>
    <Find bind:value={find} total={all.length} what="stars" />
    {#each KINDS as [kind, name, text] (kind)}
      {const rows = $derived(hit.filter((x) => x.kind === kind))}
      {#if rows.length}
        <section class="part"><h2>{name}{#if rows.length > 6}<span class="count">{rows.length}</span>{/if} <small>{text}</small></h2>
          <Rows {rows} id={(x) => x.s.spec_key} first={6} look="tasks two">
            {#snippet row(x)}
              <a class="row" href={href(slug, 'plan', x.s.spec_key)}><Star proof={x.proof} draft={x.draft} />
                <span class="what"><b><Marked text={x.s.title} /></b><small>{#if x.faded && x.draft}<Marked text={x.s.proposal?.words ?? ''} />{:else if x.draft}{toRead.has(x.s.spec_key) ? 'Waits for your eyes' : x.s.proposal?.state === 'CHANGES' ? 'Gathers again, around your words' : 'Still gathering'}, {many(x.total, 'planet')} so far{:else}{x.done} of {many(x.total, 'planet')} lit{#if x.failed}, <span class="bad">{x.failed} eclipsed</span>{/if}{#if x.waits && toRead.has(x.s.spec_key)}. Cycle {x.s.rev} waits for your eyes{/if}{/if}</small></span></a>
            {/snippet}
          </Rows>
        </section>
      {/if}
    {/each}
    {#if !hit.length}<p class="calm">{find ? `No star is called “${find}”.` : 'No stars yet. Everything begins in the dark.'}</p>{/if}
  </Load>
</Page>

<style>
  h2 small { margin-left: 8px; font-weight: 400; }
  .what b { font-size: 1.125rem; }
  @media (max-width: 679px) { h2 small { display: block; margin: 2px 0 0; } }
</style>
