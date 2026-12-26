<script lang="ts">
  import Icon from '../components/Icon.svelte';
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
  import { asking, many, sentence, starOf } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const specs = useQuery(() => specsQuery(slug));
  const open = useQuery(() => openTasksQuery(slug));
  const waiting = useQuery(() => waitingQuery(slug));

  const stars = $derived((specs.current?.data ?? []).map((s) => ({ s, ...starOf(s) })).filter((x) => x.kind !== 'faded'));
  const tasks = $derived(open.current?.data ?? []);
  const loaded = $derived([specs, open, waiting].every((q) => q.current?.data !== undefined));
  const real = $derived(stars.filter((x) => !x.draft));
  const total = $derived(real.reduce((n, x) => n + x.total, 0));
  const lit = $derived(real.reduce((n, x) => n + x.done, 0));

  /** Only these wait for the owner: a plan to read, a yes that nobody else can give, and a task whose
   *  plan changed. The oldest first. */
  const needs = $derived.by(() => {
    const byKey = new Map(tasks.map((t) => [t.task_key, t]));
    const { items = [], plans = [], questions = [] } = waiting.current?.data ?? {};
    return [
      ...items.map((a) => {
        const drift = a.reasons.some((r) => r.code === 'SPEC_DRIFT');
        const eyes = byKey.get(a.task_key)?.checks.filter((c) => c.kind === 'HUMAN') ?? [];
        return { key: a.attention_key, plan: byKey.get(a.task_key)?.spec_key, to: href(slug, 'task', a.task_key), star: null, title: a.task_title, since: a.created_at, act: drift ? 'Decide' : 'Look', text: drift ? 'Its star changed. Send it to the changed star, or let it drift.' : eyes.map((c) => c.description).join(' ') };
      }),
      ...questions.map((q) => ({ key: `ask/${q.task_key}`, plan: byKey.get(q.task_key)?.spec_key, to: href(slug, 'task', q.task_key), star: null, title: q.title, since: q.at, act: 'Answer', text: `It asks: ${q.text}` })),
      ...plans.map((p) => {
        const star = stars.find((x) => x.s.spec_key === p.spec_key);
        return { key: p.spec_key, plan: p.spec_key, to: href(slug, 'plan', p.spec_key), star: star ?? null, title: p.title, since: p.created_at, act: 'Read', text: star && !star.draft ? 'This star wants to change. You decide.' : 'A nebula that wants to be a star. You decide.' };
      }),
    ].sort((a, b) => a.since.localeCompare(b.since));
  });
  /** What went wrong stands first. */
  const flying = $derived(tasks.filter((t) => t.state === 'OPEN' && !asking(t)).map((t) => ({ t, bad: t.checks.some((c) => c.status === 'FAILED') })).sort((a, b) => Number(b.bad) - Number(a.bad) || b.t.updated_at.localeCompare(a.t.updated_at)).map((x) => x.t));

  /** What is not all lit yet. What failed stands first, then the newest. */
  const rising = $derived(real.filter((x) => x.kind !== 'bright').sort((a, b) => b.failed - a.failed || (b.s.approved_at ?? '').localeCompare(a.s.approved_at ?? '')));
  const bright = $derived(real.filter((x) => x.kind === 'bright'));

  /** The stars of the map: what needs the owner first, then the newest. The bright ones come
   *  last and all of them stay. They light the sky, also when there is no place for each. */
  const things = $derived.by((): Thing[] => {
    const rank = new Map(needs.map((n, i) => [n.plan, i] as const).toReversed());
    const at = (x: (typeof stars)[number]): number => rank.get(x.s.spec_key) ?? Infinity;
    return stars.toSorted((a, b) => (at(a) === at(b) ? Number(a.kind === 'bright') - Number(b.kind === 'bright') || Number(a.draft) - Number(b.draft) || b.s.spec_key.localeCompare(a.s.spec_key, 'en', { numeric: true }) : at(a) - at(b)))
      .map((x) => {
        const calls = rank.has(x.s.spec_key);
        return {
          body: x.draft ? { key: x.s.spec_key, kind: 'nebula', calls } : { key: x.s.spec_key, kind: 'star', share: x.done / Math.max(1, x.total), planets: x.proof.slice(0, 6), calls },
          title: x.s.title, text: x.draft ? (calls ? 'A nebula. It waits for your eyes' : 'A nebula, still gathering') : x.kind === 'bright' ? `Bright. All ${many(x.total, 'planet')} lit` : `${x.kind === 'dim' ? 'Rising' : 'Dark'}. ${x.done} of ${many(x.total, 'planet')} lit`, to: href(slug, 'plan', x.s.spec_key),
        };
      });
  });
  const summary = $derived.by(() => {
    const n = (kind: string): number => stars.filter((x) => x.kind === kind).length;
    const all = [n('bright') && many(n('bright'), 'bright star'), n('dim') && many(n('dim'), 'rising star'), n('dead') && many(n('dead'), 'dark star'), n('nebula') && many(n('nebula'), 'nebula')].filter(Boolean);
    return `Map of your sky: ${all.join(', ') || 'no star yet'}. In the middle is the event horizon.`;
  });
  const empty = $derived(loaded && !stars.length && !tasks.length);
</script>

{#snippet map()}
  <StarMap name="{slug}/sky" {things} bright={bright.length} {summary} rest={href(slug, 'plans')}
    middle={{ title: 'The event horizon', text: 'In there is the past', to: href(slug, 'records') }} />
{/snippet}

{#if empty}
  <Page title="Before the first star" lead="Everything begins in the dark. When a plan is written, a nebula appears here.">{@render map()}</Page>
{:else}
  <Page title={!loaded ? 'Sky' : total ? `${lit.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'planet is' : 'planets are'} lit` : 'No planet yet'}>
    {#snippet about()}
      {#if loaded}<p class="lead">{!total ? 'A planet is one thing you asked for.' : lit === total ? 'Nothing is left to believe.' : 'The rest is dark: said, not proven.'} {#if needs.length}<b>{many(needs.length, 'thing')} {needs.length === 1 ? 'waits' : 'wait'} for your eyes.</b>{:else}Nothing waits for you.{/if}</p>{/if}
    {/snippet}
    <Load of={[specs.current, open.current, waiting.current]}>
      {@render map()}
      <div class="beside big">
        {#if needs.length}
          <section class="part needs"><h2>Waits for your eyes{#if needs.length > 5}<span class="count">{needs.length.toLocaleString()}</span>{/if}</h2>
            <Rows rows={needs} id={(n) => n.key} first={5} look="tasks">
              {#snippet row(n)}
                <a class="row" href={n.to} data-plan={n.plan}>{#if n.star}<Star proof={n.star.proof} draft={n.star.draft} />{:else}<Sign glow="eyes" />{/if}
                  <span class="what"><b><Marked text={n.title} /></b><small><Marked text={n.text} /></small></span>
                  <span class="act">{n.act}<Icon name="fly" /></span></a>
              {/snippet}
            </Rows>
          </section>
        {/if}
        {#if flying.length}
          <section class="part"><h2>Out in the dark{#if flying.length > 5}<span class="count">{flying.length.toLocaleString()}</span>{/if}</h2>
            <Rows rows={flying} id={(t) => t.task_key} first={5} look="tasks">
              {#snippet row(t)}
                {const bad = $derived(t.checks.find((c) => c.status === 'FAILED'))}
                <a class="row" href={href(slug, 'task', t.task_key)} data-plan={t.spec_key}><Sign task={t} /><span class="what"><b><Marked text={t.title} /></b><small>{#if bad && !t.needs_new_work}<span class="bad">Eclipsed:</span> <Marked text={bad.description} />{:else}{sentence(t)}{/if}</small></span></a>
              {/snippet}
            </Rows>
          </section>
        {/if}
        {#if real.length}
          <section class="part"><h2>How far the light has come{#if rising.length > 5}<span class="count">{rising.length.toLocaleString()}</span>{/if}</h2>
            <Rows rows={rising} id={(x) => x.s.spec_key} first={5} look="tasks">
              {#snippet row(x)}
                <a class="row" href={href(slug, 'plan', x.s.spec_key)} data-plan={x.s.spec_key}><Star proof={x.proof} /><span class="what"><b><Marked text={x.s.title} /></b><small>{x.done} of {many(x.total, 'planet')} lit{#if x.failed}, <span class="bad">{x.failed} eclipsed</span>{/if}</small></span></a>
              {/snippet}
            </Rows>
            {#if bright.length}<div class="tasks"><a class="row" href={href(slug, 'plans')}><Star proof={['proven']} /><span class="what"><b>{many(bright.length, 'bright star')}</b><small>Every planet lit</small></span></a></div>{/if}
          </section>
        {/if}
      </div>
      {#if !needs.length && !flying.length && !real.length}<p class="calm">Nothing is out there yet. A plan is still being written.</p>{/if}
    </Load>
  </Page>
{/if}

<style>
  .part h2 { font-size: 1.25rem; }
  .needs { margin-top: 12px; max-width: 48rem; }
  .needs .what small { -webkit-line-clamp: 3; line-clamp: 3; }
  .act { display: inline-flex; align-items: center; gap: 8px; color: var(--ink); font-weight: 560; }
  @media (max-width: 679px) { .act { font-size: 0; gap: 0; } }
  /* What you can only look at stands beside each other, so the eye never has to cross the whole window. */
  @media (min-width: 680px) and (max-width: 1099px) { .beside { display: grid; grid-template-columns: 1fr 1fr; gap: 0 48px; } .needs { grid-column: 1 / -1; } }
  /* On a wide window all of it stands on one line under the map, and is seen at once. */
  @media (min-width: 1100px) {
    .beside { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 48px; margin-top: 12px; }
    .beside > .part { margin-top: 0; max-width: 34rem; }
    .what b { font-size: 1.0625rem; }
    .what small { font-size: .9375rem; }
    .act { font-size: 0; gap: 0; }
  }
  .beside div.tasks { margin-top: 4px; }
</style>
