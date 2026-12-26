<script lang="ts">
  import { untrack } from 'svelte';
  import Answer from '../components/Answer.svelte';
  import Diff from '../components/Diff.svelte';
  import Light from '../components/Light.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Moved from '../components/Moved.svelte';
  import Page from '../components/Page.svelte';
  import Result from '../components/Result.svelte';
  import Rows from '../components/Rows.svelte';
  import Sign from '../components/Sign.svelte';
  import Vista from '../components/Vista.svelte';
  import Words from '../components/Words.svelte';
  import Fate from '../components/Fate.svelte';
  import { Seen, movedOn, useAct } from '../lib/act.svelte.ts';
  import { brief } from '../lib/brief.ts';
  import type { Work } from '../lib/brief.ts';
  import { client } from '../lib/client.ts';
  import { compare, diff } from '../lib/diff.ts';
  import type { Part } from '../lib/diff.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { baseOf, impactQuery, missionsQuery, specQuery, specsQuery, wordsOf } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { Criterion, Requirement, SpecDetail } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import { LIGHT, many, sentence, missing, starOf, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  // The page is made again for another plan or revision, so these never change here.
  const { key, part } = untrack(() => router.route);
  const plan = key!;
  const rev = part && /^\d+$/.test(part) ? Number(part) : null;
  const NAME = { bright: 'bright', dim: 'rising', dead: 'dark', nebula: 'nebula', faded: 'faded' };
  const KIND = { PROOF: 'Signal', HUMAN: 'Your eyes' };

  const query = useQuery(() => specQuery(slug, plan, rev));
  const missions = useQuery(() => missionsQuery(slug, plan));
  const s = $derived(query.current?.data ?? null);
  const star = $derived(s && starOf(s));
  /** The list may already know this star. Then it is here at once, before the rest of its light. */
  const specs = useQuery(() => (rev === null ? specsQuery(slug) : null));
  const known = $derived(specs.current?.data?.find((x) => x.spec_key === plan));
  const newest = $derived(s?.revisions.at(-1)?.rev ?? 0);
  const drafted = $derived(s?.status === 'DRAFT');
  const checks = $derived(s?.reqs.flatMap((r) => r.criteria) ?? []);

  const base = $derived(s && baseOf(s));
  let marked = $state<boolean | null>(null);
  const marking = $derived(base !== null && (marked ?? drafted));
  const before = useQuery(() => (marking && base !== null ? specQuery(slug, plan, base) : null));
  const old = $derived(marking ? (before.current?.data ?? null) : null);
  const oldReqs = $derived(new Map(old?.reqs.map((r) => [r.lineage_id, r])));
  const oldChecks = $derived(new Map(old?.reqs.flatMap((r) => r.criteria).map((c) => [c.lineage_id, c])));
  /** With nothing to compare it is only text. With an old plan that never had it, it is new. */
  const marks = (now: string, was: string | undefined): Part[] => (!old ? [{ text: now, kind: 'same' }] : was === undefined ? [{ text: now, kind: 'new' }] : diff(was, now));
  const text = $derived(s ? compare(s.content, old?.content ?? null) : []);
  /** In a long plan the planets that did not change stand together at the end. */
  const calm = $derived(new Set(old && s && s.reqs.length > 12 ? s.reqs.filter((r) => {
    const was = oldReqs.get(r.lineage_id);
    return was && wordsOf(was) === wordsOf(r) && was.criteria.length === r.criteria.length && r.criteria.every((c) => oldChecks.get(c.lineage_id)?.description === c.description && oldChecks.get(c.lineage_id)?.kind === c.kind);
  }) : []));
  const goneReqs = $derived.by(() => {
    const now = new Set(s?.reqs.map((r) => r.lineage_id));
    return old?.reqs.filter((r) => !now.has(r.lineage_id)) ?? [];
  });
  const goneChecks = (lineage: string, now: Criterion[]): Criterion[] => oldReqs.get(lineage)?.criteria.filter((c) => !now.some((n) => n.lineage_id === c.lineage_id)) ?? [];

  /** Every task that has a check, also from an older revision, when the words are the same. */
  const works = $derived.by(() => {
    const out = new Map<string, Work[]>();
    const { tasks = [], checks: known } = missions.current?.data ?? {};
    for (const t of tasks) {
      if (t.state === 'CANCELED' || t.state === 'REJECTED' || t.rev > (s?.rev ?? 0)) continue;
      for (const c of t.checks) {
        const was = known?.get(`${t.rev}/${c.ac_key}`);
        if (was) out.set(same(was, was.requirement), [...(out.get(same(was, was.requirement)) ?? []), { t, c }]);
      }
    }
    return out;
  });
  const same = (c: Criterion, requirement: string): string => JSON.stringify([c.lineage_id, c.kind, c.description, requirement]);
  /** A cycle that nobody ignited has no probes of its own. */
  const born = $derived(!!s?.approved_at && !!missions.current?.data);
  const line = (r: Requirement) => brief(r.proof, born ? r.criteria.map((c) => ({ kind: c.kind, all: works.get(same(c, wordsOf(r))) ?? [] })) : null);
  /** Somebody who decides about a plan reads all of it. */
  const full = $derived(drafted || marking);
  const its = $derived([...(missions.current?.data?.tasks ?? [])].sort((a, b) => Number(a.state === 'DELIVERED') - Number(b.state === 'DELIVERED') || b.updated_at.localeCompare(a.updated_at)));
  const landed = $derived(its.filter((t) => t.state === 'DELIVERED').length);

  const impact = useQuery(() => (drafted && s?.rev === newest ? impactQuery(slug, plan, s.rev) : null));
  const act = useAct();
  /** All that a yes would be about. A draft can change and keep its number. */
  const exact = (x: SpecDetail): string => JSON.stringify([x.rev, x.status, x.proposal?.state, x.title, x.content, x.reqs.map((r) => [r.title, r.body, r.criteria.map((c) => [c.kind, c.description])])]);
  const now = $derived(s && exact(s));
  const seen = new Seen(() => query.current, () => now);
  async function approve(): Promise<void> {
    const read = now;
    const it = s;
    if (!it || !seen.ready) return;
    const done = await act.run((o) => client.api.approveSpec(slug, plan, it.rev, { confirm: true }, o), ({ drifted_tasks: d }) => `${it.approved ? 'The star changed.' : 'A star is born. It is dark until the first signal.'}${d.length ? ` ${many(d.length, 'probe')} ${d.length === 1 ? 'waits' : 'wait'} for you to decide.` : ''}`, async () => {
      if (exact(await client.api.getSpec(slug, plan, it.rev)) !== read) throw movedOn('This star');
    });
    if (done) approved();
  }
  const stage = $derived(drafted ? (s?.proposal?.state ?? 'WRITING') : null);
  /** Somebody can decide before it was proposed. */
  let early = $state(false);
  const open = $derived(stage === 'PROPOSED' || (early && stage !== 'REJECTED'));
  let window_ = $state<'fate' | 'change' | 'fade' | null>(null);
  let said = $state('');
  const stopped = $derived(seen.changed && !act.busy ? 'This star changed while you were writing. Turn back and look again.' : '');
  async function turn(decision: 'REQUEST_REVISION' | 'REJECT', comment: string): Promise<boolean> {
    const read = now;
    const it = s;
    if (!it || !seen.ready) return false;
    const done = await act.run((o) => client.api.decideSpec(slug, plan, it.rev, { decision, comment, confirm: true }, o), () => (decision === 'REJECT' ? 'It faded. Your words stay with it.' : 'It gathers again, around your words.'), async () => {
      if (exact(await client.api.getSpec(slug, plan, it.rev)) !== read) throw movedOn('This star');
    });
    if (done) { said = ''; approved(); }
    return done;
  }
  function approved(): void {
    window_ = null;
    seen.again();
    scrollTo(0, 0);
    void focusTitle();
  }

  // An address can name one requirement.
  let went = '';
  $effect(() => {
    const to = router.route.part ?? '';
    if (!s || to === went || !to.startsWith('REQ')) return;
    went = to;
    document.getElementById(to)?.scrollIntoView({ block: 'center' });
  });
</script>

{#snippet proof(c: Criterion, requirement: string)}
  {const all = $derived(works.get(same(c, requirement)) ?? [])}
  {#snippet one({ t, c: check }: Work)}
    <small>{#if check.result}{#if check.status === 'FAILED'}Eclipsed:{' '}{/if}<Result result={check.result} hash={t.artifact_hash} />, {#if check.status !== 'PASSED' && t.state === 'DELIVERED'}and it crossed in the dark, without this signal:{:else}for{/if}{:else if check.status === 'PASSED'}Somebody saw it and said yes to{:else if t.state === 'DELIVERED'}Crossed in the dark, without this signal:{:else}{missing(t, check)}:{/if}
      <a class="link" href={href(slug, 'task', t.task_key)}><Marked text={t.title} /></a>{#if check.status === 'PASSED' && t.state !== 'DELIVERED'}, still out there{/if}</small>
  {/snippet}
  {#if !missions.current?.data}{:else if !all.length}<small>No probe is out for it</small>
  {:else if all.length === 1}{@render one(all[0]!)}
  {:else}
    <details><summary><small>{all.filter((x) => x.c.status === 'PASSED').length} of {all.length} probes found it. <span class="gold">Look at them</span></small></summary>
      <Rows rows={all} id={(x) => x.t.task_key} first={10}>{#snippet row(x)}{@render one(x)}{/snippet}</Rows></details>
  {/if}
{/snippet}

{#snippet asks(r: Requirement)}
  {#if r.body}<p class="dim"><Diff parts={marks(r.body, oldReqs.get(r.lineage_id)?.body)} /></p>{/if}
  <ul class="asks">
    {#each r.criteria as c (c.ac_key)}
      {const was = $derived(old ? oldChecks.get(c.lineage_id) : undefined)}
      <li><i class={['ball', LIGHT[c.proof]]}></i><div><Diff parts={marks(c.description, oldChecks.get(c.lineage_id)?.description)} />{#if c.kind === 'HUMAN' || (was && was.kind !== c.kind)}{' '}<small class="kind">{KIND[c.kind]}{#if was && was.kind !== c.kind}<b class="gold">, was {KIND[was.kind]}</b>{/if}</small>{/if}
        {#if !drafted}<div class="from">{@render proof(c, wordsOf(r))}</div>{/if}</div></li>
    {/each}
    {#each goneChecks(r.lineage_id, r.criteria) as c (c.ac_key)}<li><i class="ball"></i><Diff parts={[{ text: c.description, kind: 'gone' }]} /></li>{/each}
  </ul>
{/snippet}

{#snippet planet(r: Requirement)}
  {#if full}<div class="req" id={r.req_key}><h3><Diff parts={marks(r.title, oldReqs.get(r.lineage_id)?.title)} /></h3>{@render asks(r)}</div>
  {:else}
    {const { word, text } = $derived(line(r))}
    <details class="planet" id={r.req_key} open={router.route.part === r.req_key}>
      <summary><i class={['ball', LIGHT[r.proof]]}></i><span class="what"><b><Marked text={r.title} /></b><small><span class={['word', LIGHT[r.proof]]}>{word}{#if text}:{/if}</span>{#if text}{' '}<Marked {text} />{/if}</small></span><i class="turn"></i></summary>
      {@render asks(r)}
    </details>
  {/if}
{/snippet}

{#snippet planets()}
  <section class="part"><h2>Planets <small>what you asked for</small></h2>
    <Rows rows={s!.reqs.filter((r) => !calm.has(r))} id={(r) => r.req_key} first={60} row={planet} />
    {#each goneReqs as r (r.req_key)}
      <div class="req"><h3><Diff parts={[{ text: r.title, kind: 'gone' }]} /></h3><ul>{#each r.criteria as c (c.ac_key)}<li><i class="ball"></i><Diff parts={[{ text: c.description, kind: 'gone' }]} /></li>{/each}</ul></div>
    {/each}
    {#if calm.size}<details class="part"><summary><b class="gold">{many(calm.size, 'planet')} did not move</b></summary><Rows rows={[...calm]} id={(r) => r.req_key} first={60} row={planet} /></details>{/if}
    {#if !s!.reqs.length}<p class="dim">None yet.</p>{/if}
  </section>
{/snippet}

{#snippet words(tag: 'h2' | 'h3')}
  {#each text as section, i (i)}
    <section class="part">{#if section.head.some((p) => p.text)}{#if tag === 'h2'}<h2 class="head"><Diff parts={section.head} /></h2>{:else}<h3 class="head"><Diff parts={section.head} /></h3>{/if}{/if}
      <ul>{#each section.lines as l, j (j)}<li class={{ dot: l.dot }}><Diff parts={l.parts} /></li>{/each}</ul></section>
  {/each}
{/snippet}

{#snippet probes()}
  {#if !drafted || its.length}
    <section class="part"><h2>Probes {#if its.length}<small>{landed} of {its.filter((t) => t.state !== 'CANCELED' && t.state !== 'REJECTED').length} crossed the horizon</small>{/if}</h2>
      <Load of={[missions.current]}>
        {#if its.length}
          <Rows rows={its} id={(t) => t.task_key} first={8} look="tasks">
            {#snippet row(t)}<a class="row" href={href(slug, 'task', t.task_key)}><Sign task={t} /><span class="what"><b><Marked text={t.title} /></b><small>{sentence(t)}</small></span></a>{/snippet}
          </Rows>
        {:else}<p class="dim">None yet. Nothing was sent out.</p>{/if}
      </Load>
    </section>
  {/if}
{/snippet}

<Page title={s?.title ?? known?.title ?? plan}>
  {#snippet sky()}
    {const it = $derived(star ?? (known && starOf(known)))}
    {#if it?.draft}<Vista of="nebula" />{:else if it}<Vista of="star" lit={it.done / Math.max(1, it.total)} planets={it.proof} />{/if}
  {/snippet}
  {#snippet path()}<p class="path"><a href={href(slug, 'plans')}>Stars</a><span class="mono">{plan}{#if s}, cycle {s.rev}{/if}</span></p>{/snippet}
  {#snippet about()}
    {#if s && star}
      <p class="lead">
        {#if drafted}<b>{stage === 'REJECTED' ? 'It faded. You gave it no light.' : stage === 'PROPOSED' ? 'It waits for your eyes.' : stage === 'CHANGES' ? 'It gathers again, around your words.' : 'It is still gathering.'}</b> {s.approved ? 'A star that wants to change. It has not yet.' : stage === 'REJECTED' ? 'It never became a star.' : 'A nebula, not a star yet.'} Written by <Marked text={s.created_by} />.
        {:else}<b>A {NAME[star.kind]} star, {star.done} of {many(star.total, 'planet')} lit.</b> {star.kind === 'bright' ? 'Nothing is left to believe.' : star.done ? 'Every signal feeds it.' : 'It waits for the first light.'}{/if}
      </p>
      {#if s.rev !== newest}<p class="gold">This is old light. There is a newer cycle. <a class="link" href={href(slug, 'plan', plan)}>Fly to cycle {newest}</a></p>{/if}
      {#if s.approved}<p class="dim">Cycle {s.approved.rev} shines until you say yes to this one: {s.approved.proven.done} of {s.approved.proven.total} lit. <a class="link" href={href(slug, 'plan', plan, s.approved.rev)}>See it</a></p>{/if}
      {#if base !== null}
        <label class="switch"><input type="checkbox" checked={marking} onchange={(e) => (marked = e.currentTarget.checked)} /><span></span>Show what moved since cycle {base}</label>
        {#if marking && before.current?.error}<p class="bad" role="alert">Cycle {base} did not reach you, so nothing is marked. <button onclick={() => before.current?.refresh()}>Look again</button></p>{/if}
      {/if}
    {/if}
  {/snippet}
  <Load of={[query.current]}>
    <div class="star big">
      {#if s!.proposal?.words}<section class="part yours"><h2>What you said <small>{when(s!.proposal.at!)}</small></h2><p><Marked text={s!.proposal.words} /></p></section>{/if}
      <div class="pair">
        {#if drafted}<div>{@render words('h2')}</div><div>{@render planets()}{@render probes()}</div>
        {:else}<div>{@render planets()}</div><div>{@render probes()}</div>{/if}
      </div>
      {#if !drafted}<section class="part plan"><h2>The plan</h2><div class="texts">{@render words('h3')}</div></section>{/if}
      <aside>
        {#if !window_}<Answer {act} onsent={approved} />{/if}
        {#if drafted && s!.rev === newest}
          <section class="ask"><h2>{stage === 'REJECTED' ? 'Nothing waits for your eyes' : !open ? 'Still gathering' : s!.approved ? 'Shall this star change?' : 'Shall this become a star?'}</h2>
            {#if stage === 'REJECTED'}<p class="dim">{s!.approved ? `Cycle ${s!.approved.rev} shines on, untouched.` : 'No probe can fly to it.'} It is not erased: another cycle can still begin here.</p>
            {:else if !open}<p class="dim">It has not asked for your eyes yet, and it can still change.</p>{#if checks.length}<button class="flat early" onclick={() => (early = true)}>Decide now anyway</button>{/if}
            {:else if checks.length}
              <p class="dim">Its light has to come from {many(checks.filter((c) => c.kind === 'PROOF').length, 'signal')}{#if checks.some((c) => c.kind === 'HUMAN')}{' and '}{many(checks.filter((c) => c.kind === 'HUMAN').length, 'look')} from your own eyes{/if}.</p>
              {#if impact.current?.data?.affected_tasks.length}
                <p class="gold">{many(impact.current.data.affected_tasks.length, 'probe')} would lose the way, and you decide where {impact.current.data.affected_tasks.length === 1 ? 'it goes' : 'each goes'}:</p>
                <Rows rows={impact.current.data.affected_tasks} id={(t) => t.task_key} first={5}>{#snippet row(t)}<a class="link" href={href(slug, 'task', t.task_key)}><Marked text={t.title} /></a>{/snippet}</Rows>
              {/if}
              {#if seen.changed && !act.busy}<Moved {seen} what="This star" />
              {/if}
            {:else}<p class="dim">Nothing here can be shown yet, so it can not become a star.</p>{/if}
          </section>
          {#if open && checks.length && !(seen.changed && !act.busy)}<div class="deck"><button class="primary" disabled={!act.ready || !seen.ready || (marking && !old && !before.current?.error)} onclick={() => (window_ = 'fate')}>Decide its fate</button></div>{/if}
        {/if}
        <details class="part"><summary class="gold">All cycles of this star</summary>
          <ul class="revs">{#each s!.revisions.toReversed() as r (r.rev)}<li><a class="link" href={href(slug, 'plan', plan, r.rev)} aria-current={r.rev === s!.rev ? 'true' : undefined}>Cycle {r.rev}</a> <small>{r.status === 'DRAFT' ? (r.proposal?.state === 'REJECTED' ? 'it faded' : r.proposal?.state === 'PROPOSED' ? 'waits for your eyes' : 'still gathering') : r.approved_at ? `ignited ${when(r.approved_at)}` : 'never born, a newer one came'}</small></li>{/each}</ul>
          {#if s!.approved_by}<p><small>Cycle {s!.rev} was ignited by <Marked text={s!.approved_by} />.{#if s!.approval_note} <Marked text={s!.approval_note} />{/if}</small></p>{/if}
        </details>
      </aside>
    </div>
  </Load>
</Page>

{#if window_ && s}
  {const close = () => { window_ = null; }}
  {const back = () => { window_ = window_ && !(act.error && !act.unknown) ? 'fate' : null; }}
  {#if window_ === 'fate'}
    <Fate {act} title={s.approved ? 'Shall this star change?' : 'Shall this become a star?'} of={now!} press="Ignite cycle {s.rev}" hold="Hold to ignite cycle {s.rev}" note="You approve this plan. Nobody can change cycle {s.rev} after that." ready={act.ready && seen.ready} {stopped} onyes={approve} onclose={close}
      ways={stage === 'WRITING' || stage === 'CHANGES' ? [] : [{ name: 'Shape it again', text: 'It gathers again, around your words.', go: () => (window_ = 'change') }, { name: 'Let it fade', text: 'It gets no light. It is not erased.', stop: true, go: () => (window_ = 'fade') }]} />
  {:else if window_ === 'change'}
    <Words {act} title="What do you see instead?" ask="Your words" bind:words={said} {stopped} send="Shape it again" back="Turn back" onsend={(c) => turn('REQUEST_REVISION', c)} onclose={back}><p>You ask for changes in this plan. It goes back into the dark and gathers again. Your words stay with it.</p></Words>
  {:else}
    <Words {act} title="Let it fade?" ask="Why does it get no light?" bind:words={said} {stopped} send="Let it fade" danger back="Turn back" onsend={(c) => turn('REJECT', c)} onclose={back}><p>You reject this plan. {s.approved ? `Cycle ${s.approved.rev} stays as it is, and so do its probes.` : 'It never becomes a star.'} It is not erased: it can still be read, with your words.</p></Words>
  {/if}
{/if}

<style>
  .yours { max-width: 68ch; margin: 0 0 40px; padding-left: 20px; border-left: 1px solid var(--gold); }
  .yours h2 { font-size: 1.0625rem; }
  .yours p { margin-top: 6px; font-size: 1.125rem; white-space: pre-wrap; overflow-wrap: anywhere; }
  .early { margin: 12px 0 0 -12px; }
  .star { margin-top: 36px; }
  .star p { max-width: 68ch; }
  .pair, .texts { display: grid; gap: 40px; }
  .pair .part, .texts .part { margin-top: 0; }
  .pair .part + .part { margin-top: 32px; }
  .part > h2, .ask h2 { font-size: 1.25rem; }
  h2 small { margin-left: 8px; font-weight: 400; }
  h3 { margin: 0; font-size: 1.0625rem; font-weight: 560; line-height: 1.35; }
  .part li { line-height: 1.6; overflow-wrap: anywhere; }
  .head + ul > li { padding: 4px 0; font-size: 1.0625rem; }
  .dot { position: relative; padding-left: 20px !important; }
  .dot::before { content: ""; position: absolute; left: 2px; top: 1.02em; width: 5px; height: 5px; border-radius: 50%; background: #6d675b; }
  .part.plan { margin-top: 48px; padding-top: 32px; border-top: 1px solid var(--hair); }
  .texts { gap: 28px; margin-top: 20px; }
  /* One planet is one line, like everything in the sky. */
  .planet > summary { display: flex; align-items: center; gap: 18px; min-height: 0; margin: 0 -12px; padding: 10px 12px; border-radius: 16px; transition: background 160ms; }
  .planet > summary > .ball { width: 18px; height: 18px; margin: 0 3px; }
  .planet .what small { -webkit-line-clamp: 4; line-clamp: 4; }
  .word.proven { color: var(--gold); }
  .word.failed { color: var(--red); }
  .turn { flex: none; width: 8px; height: 8px; margin: 0 4px 4px; border: solid var(--dim); border-width: 0 1.5px 1.5px 0; rotate: 45deg; transition: rotate 160ms; }
  .planet[open] .turn { rotate: 225deg; margin: 4px 4px 0; }
  .planet > :global(:not(summary)) { margin-left: 42px; }
  @media (hover: hover) { .planet > summary:hover { background: rgba(236, 232, 222, .06); } }
  .planet, .req { scroll-margin: 120px; }
  .req { padding: 10px 0; }
  .asks { padding: 4px 0 8px; }
  .asks li { display: grid; grid-template-columns: 10px minmax(0, 1fr); gap: 12px; padding: 4px 0; }
  .asks .ball { margin-top: 8px; }
  .kind { white-space: nowrap; }
  .kind::before { content: "· "; }
  .from { font-size: .9375rem; line-height: 1.5; }
  .from :global(li) { display: block; }
  summary { cursor: pointer; min-height: 32px; padding: 6px 0; }
  .star aside > :global(*) { margin-top: 40px; }
  .ask p { margin-top: 8px; }
  .revs a { display: inline-block; padding: 6px 0; }
  .switch { position: relative; display: flex; align-items: center; gap: 12px; min-height: 44px; }
  .switch input { position: absolute; opacity: 0; width: 44px; height: 44px; margin: 0; cursor: pointer; }
  .switch span { flex: none; position: relative; width: 36px; height: 20px; border-radius: 10px; background: #3a3831; transition: background 200ms; }
  .switch span::after { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--ink); transition: transform 260ms var(--ease), background 200ms; }
  .switch input:checked + span { background: var(--ink); }
  .switch input:checked + span::after { transform: translateX(16px); background: var(--on); }
  .switch input:focus-visible + span { outline: 2px solid var(--gold); outline-offset: 3px; }
  @media (min-width: 680px) { .texts { grid-template-columns: 1fr 1fr; gap: 32px 48px; } }
  @media (min-width: 900px) {
    .star { margin-top: 44px; }
    .pair { grid-template-columns: 1fr 1fr; gap: 64px; }
    .texts { column-gap: 64px; }
    .star aside { display: contents; }
    .ask { padding-top: 32px; border-top: 1px solid var(--hair); }
    /* The question comes after the plan, but its button is always there. */
    .star .deck { position: sticky; z-index: 3; bottom: 0; grid-template-columns: 300px; align-items: center; gap: 16px; margin: 0; padding: 20px 0 24px; }
    .star .deck::before { content: ""; position: absolute; z-index: -1; inset: 0 calc(-1 * var(--side)); background: linear-gradient(transparent, var(--bg) 24px 75%, transparent); mask-image: linear-gradient(90deg, transparent, #000 var(--side) calc(100% - var(--side)), transparent); }
  }
</style>
