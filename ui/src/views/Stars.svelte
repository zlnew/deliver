<script lang="ts">
  import Find from '../components/Find.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import Star from '../components/Star.svelte';
  import { useQuery } from '../lib/query.svelte.ts';
  import { specsQuery } from '../lib/resources.ts';
  import { href } from '../lib/router.svelte.ts';
  import { finds, many, starOf } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const specs = useQuery(() => specsQuery(slug));
  let find = $state('');
  const KINDS = [
    ['nebula', 'Nebulas', 'Plans nobody approved yet. Not a star so far.'], ['dim', 'Dim stars', 'Some planets are lit.'],
    ['dead', 'Dead stars', 'Nothing is proven. Only words so far.'], ['bright', 'Bright stars', 'Every planet is lit. Nothing is left to believe.'],
  ] as const;
  const all = $derived((specs.current?.data ?? []).map((s) => ({ s, ...starOf(s) })));
  const hit = $derived.by(() => {
    const has = finds(find);
    return all.filter(({ s }) => has(s.title, s.spec_key)).sort((a, b) => (b.s.approved_at ?? b.s.created_at).localeCompare(a.s.approved_at ?? a.s.created_at));
  });
</script>

<Page title="Stars" lead="A star is a plan, and its planets are what you asked for. It has no light of its own. It shines as much as is proven." hole="corner">
  <Load of={[specs.current]}>
    <Find bind:value={find} total={all.length} what="stars" />
    {#each KINDS as [kind, name, text] (kind)}
      {const rows = $derived(hit.filter((x) => x.kind === kind))}
      {#if rows.length}
        <section class="part"><h2>{name}{#if rows.length > 6}<span class="count">{rows.length}</span>{/if} <small>{text}</small></h2>
          <Rows {rows} id={(x) => x.s.spec_key} first={6} look="tasks two">
            {#snippet row(x)}
              <a class="row" href={href(slug, 'plan', x.s.spec_key)}><Star proof={x.proof} draft={x.draft} />
                <span class="what"><b><Marked text={x.s.title} /></b><small>{#if x.draft}{x.total ? 'Read it' : 'Still being written'}, {many(x.total, 'planet')} so far{:else}{x.done} of {many(x.total, 'planet')} lit{#if x.failed}, <span class="bad">{x.failed} eclipsed</span>{/if}{#if x.waits}. Revision {x.s.rev} waits to be read{/if}{/if}</small></span></a>
            {/snippet}
          </Rows>
        </section>
      {/if}
    {/each}
    {#if !hit.length}<p class="calm">{find ? `No star is called “${find}”.` : 'No stars yet. Tell an agent what you want, and a nebula appears.'}</p>{/if}
  </Load>
</Page>

<style>
  h2 small { margin-left: 8px; font-weight: 400; }
  .what b { font-size: 1.125rem; }
  @media (max-width: 899px) { h2 small { display: block; margin: 2px 0 0; } }
</style>
