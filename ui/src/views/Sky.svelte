<script lang="ts">
  import Checks from '../components/Checks.svelte';
  import Find from '../components/Find.svelte';
  import Icon from '../components/Icon.svelte';
  import Light from '../components/Light.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import Sign from '../components/Sign.svelte';
  import Star from '../components/Star.svelte';
  import StarMap from '../components/StarMap.svelte';
  import type { Thing } from '../components/StarMap.svelte';
  import { useQuery } from '../lib/query.svelte.ts';
  import { openTasksQuery, specsQuery, waitingQuery } from '../lib/resources.ts';
  import { href } from '../lib/router.svelte.ts';
  import { LIGHT, finds, many, sentence, starOf, upper } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const specs = useQuery(() => specsQuery(slug));
  const open = useQuery(() => openTasksQuery(slug));
  const waiting = useQuery(() => waitingQuery(slug));
  let find = $state('');

  const stars = $derived((specs.current?.data ?? []).map((s) => ({ s, ...starOf(s) })));
  const tasks = $derived(open.current?.data ?? []);
  const loaded = $derived([specs, open, waiting].every((q) => q.current?.data !== undefined));
  const real = $derived(stars.filter((x) => !x.draft));
  const total = $derived(real.reduce((n, x) => n + x.total, 0));
  const lit = $derived(real.reduce((n, x) => n + x.done, 0));

  /** Only these wait for the owner: a plan to read, a yes that nobody else can give, and a task whose
   *  plan changed. The oldest first. */
  const needs = $derived.by(() => {
    const byKey = new Map(tasks.map((t) => [t.task_key, t]));
    const { items = [], plans = [] } = waiting.current?.data ?? {};
    return [
      ...items.map((a) => {
        const drift = a.reasons.some((r) => r.code === 'SPEC_DRIFT');
        const eyes = byKey.get(a.task_key)?.checks.filter((c) => c.kind === 'HUMAN') ?? [];
        return { key: a.attention_key, plan: byKey.get(a.task_key)?.spec_key, to: href(slug, 'task', a.task_key), star: null, title: a.task_title, since: a.created_at, act: drift ? 'Decide' : 'Look', kind: drift ? 'The plan changed' : 'Only your yes is missing', text: drift ? 'Move it to the changed plan, or call it off.' : eyes.map((c) => c.description).join(' ') };
      }),
      ...plans.map((p) => {
        const star = stars.find((x) => x.s.spec_key === p.spec_key);
        return { key: p.spec_key, plan: p.spec_key, to: href(slug, 'plan', p.spec_key), star: star ?? null, title: p.title, since: p.created_at, act: 'Read', kind: star && !star.draft ? 'A changed plan to read' : 'A plan to read', text: `Revision ${p.rev}, written by ${p.created_by}.` };
      }),
    ].sort((a, b) => a.since.localeCompare(b.since));
  });
  /** What went wrong stands first. */
  const flying = $derived(tasks.filter((t) => t.state === 'OPEN').map((t) => ({ t, bad: t.checks.some((c) => c.status === 'FAILED') })).sort((a, b) => Number(b.bad) - Number(a.bad) || b.t.updated_at.localeCompare(a.t.updated_at)).map((x) => x.t));

  const ORDER = { FAILED: 0, NO_PROOF: 1, PROVEN: 2 };
  const groups = $derived.by(() => {
    const has = finds(find);
    return real.filter((x) => x.kind !== 'bright').map((x) => ({ ...x, rows: x.waits ? [] : x.s.reqs.filter((r) => has(r.title, r.req_key, x.s.title)).sort((a, b) => ORDER[a.proof] - ORDER[b.proof]) }))
      .filter((x) => x.rows.length || (x.waits && has(x.s.title))).sort((a, b) => b.failed - a.failed || (b.s.approved_at ?? '').localeCompare(a.s.approved_at ?? ''));
  });
  const bright = $derived(real.filter((x) => x.kind === 'bright'));

  /** The stars of the map: what needs the owner first, then the newest. The bright ones are in the hole. */
  const things = $derived.by((): Thing[] => {
    const rank = new Map(needs.map((n, i) => [n.plan, i] as const).toReversed());
    const at = (x: (typeof stars)[number]): number => rank.get(x.s.spec_key) ?? Infinity;
    return stars.filter((x) => x.kind !== 'bright').sort((a, b) => (at(a) === at(b) ? Number(a.draft) - Number(b.draft) || b.s.spec_key.localeCompare(a.s.spec_key, 'en', { numeric: true }) : at(a) - at(b)))
      .map((x) => {
        const calls = rank.has(x.s.spec_key);
        return {
          body: x.draft ? { key: x.s.spec_key, kind: 'nebula', calls } : { key: x.s.spec_key, kind: 'star', share: x.done / Math.max(1, x.total), planets: x.proof.slice(0, 6), calls },
          title: x.s.title, text: x.draft ? 'A nebula, not a star yet' : `${upper(x.kind)}. ${x.done} of ${many(x.total, 'planet')} lit`, to: href(slug, 'plan', x.s.spec_key),
        };
      });
  });
  const summary = $derived.by(() => {
    const n = (kind: string): number => stars.filter((x) => x.kind === kind).length;
    const all = [n('dim') && many(n('dim'), 'dim star'), n('dead') && many(n('dead'), 'dead star'), n('nebula') && many(n('nebula'), 'nebula')].filter(Boolean);
    return `Map of your sky: ${all.join(', ') || 'no open star'}. ${bright.length ? `${many(bright.length, 'bright star')} fell into the event horizon.` : 'No star is bright yet.'}`;
  });
  const empty = $derived(loaded && !stars.length && !tasks.length);
</script>

{#snippet map()}
  <StarMap name="{slug}/sky" {things} fell={bright.map((x) => x.s.spec_key)} {summary} rest={href(slug, 'plans')}
    middle={{ title: 'The event horizon', text: bright.length ? `${many(bright.length, 'bright star')} fell in` : 'No star is bright yet', to: href(slug, 'plans') }} />
{/snippet}

{#if empty}
  <Page title="Before the first star" lead="Tell an agent what you want. It writes a plan, and here a nebula appears.">{@render map()}</Page>
{:else}
  <Page title={!loaded ? 'Sky' : total ? `${lit.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'planet is' : 'planets are'} lit` : 'No planet yet'}>
    {#snippet about()}
      {#if loaded}<p class="lead">{!total ? 'A planet is something you asked for.' : lit === total ? 'Nothing is left to believe.' : 'The rest is dark: said, not proven.'} {#if needs.length}<b>{many(needs.length, 'thing')} {needs.length === 1 ? 'needs' : 'need'} you.</b>{:else}Nothing needs you.{/if}</p>{/if}
    {/snippet}
    <Load of={[specs.current, open.current, waiting.current]}>
      {@render map()}
      {#if needs.length}
        <div class="needs">
          <Rows rows={needs} id={(n) => n.key} first={5} label="What needs you">
            {#snippet row(n)}
              <a href={n.to} data-plan={n.plan}>{#if n.star}<Star proof={n.star.proof} draft={n.star.draft} />{:else}<Sign task={{ state: 'NEEDS_ATTENTION', checks: [] }} />{/if}
                <span class="what"><b><Marked text={n.title} /></b><small><span class="gold">{n.kind}.</span> <Marked text={n.text} /></small></span>
                <span class="act">{n.act}<Icon name="fly" /></span></a>
            {/snippet}
          </Rows>
        </div>
      {/if}
      {#if flying.length}
        <section class="part"><h2>On their way{#if flying.length > 6}<span class="count">{flying.length.toLocaleString()}</span>{/if}</h2>
          <Rows rows={flying} id={(t) => t.task_key} first={6} look="tasks">
            {#snippet row(t)}
              <a class="row" href={href(slug, 'task', t.task_key)} data-plan={t.spec_key}><Sign task={t} /><span class="what"><b><Marked text={t.title} /></b><small>{sentence(t)}</small></span></a>
              <Checks task={t} small />
            {/snippet}
          </Rows>
        </section>
      {/if}
      {#if real.length}
        <section class="part"><h2>What is proven</h2>
          <Find bind:value={find} total={real.filter((x) => x.kind !== 'bright').reduce((n, x) => n + x.total, 0)} what="planets" />
          <Rows rows={groups} id={(g) => g.s.spec_key} first={6} look="groups">
            {#snippet row(g)}
              <h3><Star proof={g.proof} /><a class="link" href={href(slug, 'plan', g.s.spec_key)} data-plan={g.s.spec_key}><Marked text={g.s.title} /></a><small>{g.done} of {g.total} lit</small></h3>
              {#if g.waits}<p class="dim">Revision {g.s.rev} waits to be read.</p>{/if}
              <Rows rows={g.rows} id={(r) => r.req_key} first={8} look="asked">
                {#snippet row(r)}
                  <a href={href(slug, 'plan', g.s.spec_key, r.req_key)} data-plan={g.s.spec_key}><i class={['ball', LIGHT[r.proof]]}></i><Marked text={r.title} /><Light state={LIGHT[r.proof]} /></a>
                {/snippet}
              </Rows>
            {/snippet}
          </Rows>
          {#if find && !groups.length}<p class="calm">Nothing dark is called “{find}”.</p>{/if}
          {#if bright.length && !find}<p class="bright"><Star proof={['proven', 'proven', 'proven']} /><a class="link" href={href(slug, 'plans')}>{many(bright.length, 'bright star')}</a> <small>every planet lit</small></p>{/if}
        </section>
      {/if}
      {#if !needs.length && !flying.length && !real.length}<p class="calm">Nothing is on its way yet. A plan is still being written.</p>{/if}
    </Load>
  </Page>
{/if}

<style>
  .lead b { color: var(--ink); font-weight: 560; }
  .needs { margin: 18px -12px 0; }
  .needs a { display: flex; align-items: center; gap: 16px; padding: 16px 12px; border-radius: 20px; transition: background 160ms; }
  .needs :global(li + li) { border-top: 1px solid var(--veil); }
  /* One width for every sign, so the titles stand under each other. */
  .needs a > :global(svg:first-child) { width: 56px; height: 56px; }
  .needs .what { gap: 3px; }
  .needs .what b { font-size: 1.25rem; font-weight: 560; line-height: 1.35; }
  .needs .what small { font-size: 1rem; -webkit-line-clamp: 3; line-clamp: 3; }
  .act { display: inline-flex; align-items: center; gap: 8px; color: var(--gold); font-weight: 560; }
  .part :global(.groups) { display: grid; gap: 30px; margin-top: 18px; }
  h3, .bright { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; margin: 0 0 6px -12px; font-size: 1.0625rem; font-weight: 560; }
  h3 a { overflow-wrap: anywhere; flex: 0 1 auto; max-width: calc(100% - 70px); }
  .bright { margin-top: 26px; }
  .part :global(.asked) { margin: 0 -12px; }
  .part :global(.asked a) { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; gap: 2px 12px; align-items: center; padding: 11px 12px; border-radius: 16px; overflow-wrap: anywhere; }
  @media (hover: hover) { .needs a:hover, .part :global(.asked a:hover) { background: rgba(236, 232, 222, .06); } }
  @media (max-width: 899px) { .needs a { gap: 12px; } .act { font-size: 0; gap: 0; } }
</style>
