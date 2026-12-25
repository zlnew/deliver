<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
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
  import Yes from '../components/Yes.svelte';
  import { Seen, movedOn, useAct } from '../lib/act.svelte.ts';
  import { client } from '../lib/client.ts';
  import { compare, diff } from '../lib/diff.ts';
  import type { Part } from '../lib/diff.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { impactQuery, missionsQuery, specQuery, wordsOf } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { Check, Criterion, Requirement, SpecDetail, TaskRow } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import { LIGHT, many, missing, sentence, starOf, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  // The page is made again for another plan or revision, so these never change here.
  const { key, part } = untrack(() => router.route);
  const plan = key!;
  const rev = part && /^\d+$/.test(part) ? Number(part) : null;
  const KIND = { PROOF: 'Proof', HUMAN: 'Your eyes' };

  const query = useQuery(() => specQuery(slug, plan, rev));
  const missions = useQuery(() => missionsQuery(slug, plan));
  const s = $derived(query.current?.data ?? null);
  const star = $derived(s && starOf(s));
  const newest = $derived(s?.revisions.at(-1)?.rev ?? 0);
  const drafted = $derived(s?.status === 'DRAFT');
  const checks = $derived(s?.reqs.flatMap((r) => r.criteria) ?? []);

  /** What to compare with: the plan that counts now, or else the revision before. */
  const base = $derived.by(() => {
    if (!s) return null;
    const before = s.revisions.filter((r) => r.rev < s.rev);
    return (before.findLast((r) => r.status !== 'DRAFT' && r.approved_at) ?? before.at(-1))?.rev ?? null;
  });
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

  /** Every task that has a check, also from another revision, when the words are the same. */
  const works = $derived.by(() => {
    const out = new SvelteMap<string, { t: TaskRow; c: Check }[]>();
    const { tasks = [], checks: known } = missions.current?.data ?? {};
    for (const t of tasks) {
      if (t.state === 'CANCELED' || t.state === 'REJECTED') continue;
      for (const c of t.checks) {
        const was = known?.get(`${t.rev}/${c.ac_key}`);
        if (was) out.set(same(was, was.requirement), [...(out.get(same(was, was.requirement)) ?? []), { t, c }]);
      }
    }
    return out;
  });
  const same = (c: Criterion, requirement: string): string => JSON.stringify([c.lineage_id, c.kind, c.description, requirement]);
  const its = $derived([...(missions.current?.data?.tasks ?? [])].sort((a, b) => Number(a.state === 'DELIVERED') - Number(b.state === 'DELIVERED') || b.updated_at.localeCompare(a.updated_at)));
  const landed = $derived(its.filter((t) => t.state === 'DELIVERED').length);

  const impact = useQuery(() => (drafted && s?.rev === newest ? impactQuery(slug, plan, s.rev) : null));
  const act = useAct();
  /** All that a yes would be about. A draft can change and keep its number. */
  const exact = (x: SpecDetail): string => JSON.stringify([x.rev, x.status, x.title, x.content, x.reqs.map((r) => [r.title, r.body, r.criteria.map((c) => [c.kind, c.description])])]);
  const now = $derived(s && exact(s));
  const seen = new Seen(() => query.current, () => now);
  async function approve(): Promise<void> {
    const read = now;
    const it = s;
    if (!it || !seen.ready) return;
    const done = await act.run((o) => client.api.approveSpec(slug, plan, it.rev, { confirm: true }, o), ({ drifted_tasks: d }) => `${it.approved ? 'The changed plan counts now.' : 'A new star. It is dark until the first proof.'}${d.length ? ` ${many(d.length, 'task')} ${d.length === 1 ? 'waits' : 'wait'} for you to decide.` : ''}`, async () => {
      if (exact(await client.api.getSpec(slug, plan, it.rev)) !== read) throw movedOn('This plan');
    });
    if (done) approved();
  }
  function approved(): void {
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
  {#snippet one({ t, c: check }: { t: TaskRow; c: Check })}
    <small>{#if check.result}{#if check.status === 'FAILED'}The proof failed:{' '}{/if}<Result result={check.result} hash={t.artifact_hash} />, {#if check.status !== 'PASSED' && t.state === 'DELIVERED'}and it landed on somebody’s word without this proof:{:else}for{/if}{:else if check.status === 'PASSED'}Somebody looked and said yes to{:else if t.state === 'DELIVERED'}Landed on somebody’s word, without this proof:{:else}{missing(t, check)}:{/if}
      <a class="link" href={href(slug, 'task', t.task_key)}><Marked text={t.title} /></a>{#if check.status === 'PASSED' && t.state !== 'DELIVERED'}, still on its way{/if}</small>
  {/snippet}
  {#if !missions.current?.data}{:else if !all.length}<small>No mission yet</small>
  {:else if all.length === 1}{@render one(all[0]!)}
  {:else}
    <details><summary><small>{all.filter((x) => x.c.status === 'PASSED').length} of {all.length} missions have it. <span class="gold">Show them</span></small></summary>
      <Rows rows={all} id={(x) => x.t.task_key} first={10}>{#snippet row(x)}{@render one(x)}{/snippet}</Rows></details>
  {/if}
{/snippet}

{#snippet planet(r: Requirement)}
        <div class="req" id={r.req_key}>
          <h3><span><Diff parts={marks(r.title, oldReqs.get(r.lineage_id)?.title)} /></span>{#if !drafted}<Light state={LIGHT[r.proof]} />{/if}</h3>
          {#if r.body}<p class="dim"><Diff parts={marks(r.body, oldReqs.get(r.lineage_id)?.body)} /></p>{/if}
          <ul>
            {#each r.criteria as c (c.ac_key)}
              <li><i class={['ball', LIGHT[c.proof]]}></i><div><Diff parts={marks(c.description, oldChecks.get(c.lineage_id)?.description)} /> <small class="kind">{KIND[c.kind]}{#if old && oldChecks.has(c.lineage_id) && oldChecks.get(c.lineage_id)!.kind !== c.kind}<b class="gold">, was {KIND[oldChecks.get(c.lineage_id)!.kind]}</b>{/if}</small>
                {#if !drafted}<div class="from">{@render proof(c, wordsOf(r))}</div>{/if}</div></li>
            {/each}
            {#each goneChecks(r.lineage_id, r.criteria) as c (c.ac_key)}<li><i class="ball"></i><Diff parts={[{ text: c.description, kind: 'gone' }]} /></li>{/each}
          </ul>
        </div>
{/snippet}

{#snippet planets()}
  <section class="part"><h2>Planets <small>what you asked for</small></h2>
    <Rows rows={s!.reqs.filter((r) => !calm.has(r))} id={(r) => r.req_key} first={60} row={planet} />
    {#each goneReqs as r (r.req_key)}
      <div class="req"><h3><Diff parts={[{ text: r.title, kind: 'gone' }]} /></h3><ul>{#each r.criteria as c (c.ac_key)}<li><i class="ball"></i><Diff parts={[{ text: c.description, kind: 'gone' }]} /></li>{/each}</ul></div>
    {/each}
    {#if calm.size}<details class="part"><summary><b class="gold">{many(calm.size, 'planet')} did not change</b></summary><Rows rows={[...calm]} id={(r) => r.req_key} first={60} row={planet} /></details>{/if}
    {#if !s!.reqs.length}<p class="dim">None yet.</p>{/if}
  </section>
{/snippet}

{#snippet words()}
  {#each text as section, i (i)}
    <section class="part">{#if section.head.some((p) => p.text)}<h2><Diff parts={section.head} /></h2>{/if}
      <ul>{#each section.lines as l, j (j)}<li class={{ dot: l.dot }}><Diff parts={l.parts} /></li>{/each}</ul></section>
  {/each}
{/snippet}

<Page title={s?.title ?? plan}>
  {#snippet path()}<p class="path"><a href={href(slug, 'plans')}>Stars</a><span class="mono">{plan}{#if s}, revision {s.rev}{/if}</span></p>{/snippet}
  {#snippet about()}
    {#if s && star}
      <p class="lead">
        {#if drafted}{s.approved ? 'A changed plan. It does not count yet.' : 'A nebula, not a star yet.'} Written by <Marked text={s.created_by} />.
        {:else}<b>A {star.kind} star, {star.done} of {many(star.total, 'planet')} lit.</b> {star.kind === 'bright' ? 'Nothing is left to believe.' : star.done ? 'Each proof gives it more light.' : 'A plan has no light of its own. It waits for the first proof.'}{/if}
      </p>
      {#if s.rev !== newest}<p class="gold">There is a newer revision. <a class="link" href={href(slug, 'plan', plan)}>Go to revision {newest}</a></p>{/if}
      {#if s.approved}<p class="dim">Revision {s.approved.rev} counts until you approve this one: {s.approved.proven.done} of {s.approved.proven.total} lit. <a class="link" href={href(slug, 'plan', plan, s.approved.rev)}>See it</a></p>{/if}
      {#if base !== null}
        <label class="switch"><input type="checkbox" checked={marking} onchange={(e) => (marked = e.currentTarget.checked)} /><span></span>Mark what changed since revision {base}</label>
        {#if marking && before.current?.error}<p class="bad" role="alert">Revision {base} did not load, so nothing is marked. <button onclick={() => before.current?.refresh()}>Try again</button></p>{/if}
      {/if}
    {/if}
  {/snippet}
  <Load of={[query.current]}>
    <div class="split">
      <div>{#if drafted}{@render words()}{@render planets()}{:else}{@render planets()}{@render words()}{/if}</div>
      <aside>
        <Answer {act} onsent={approved} />
        {#if drafted && s!.rev === newest}
          <section><h2>{s!.approved ? 'Shall this plan count?' : 'Shall this become a star?'}</h2>
            {#if checks.length}
              <p class="dim">Its light has to come from {many(checks.filter((c) => c.kind === 'PROOF').length, 'proof')}{#if checks.some((c) => c.kind === 'HUMAN')}{' and '}{many(checks.filter((c) => c.kind === 'HUMAN').length, 'look')} from your own eyes{/if}.</p>
              {#if impact.current?.data?.affected_tasks.length}
                <p class="gold">{many(impact.current.data.affected_tasks.length, 'task')} would stop, and you decide what happens to {impact.current.data.affected_tasks.length === 1 ? 'it' : 'each'}:</p>
                <Rows rows={impact.current.data.affected_tasks} id={(t) => t.task_key} first={5}>{#snippet row(t)}<a class="link" href={href(slug, 'task', t.task_key)}><Marked text={t.title} /></a>{/snippet}</Rows>
              {/if}
              <p class="dim">Want something else? Tell your agent. Its new draft takes the place of this one.</p>
              {#if seen.changed && !act.busy}<Moved {seen} what="This plan" />
              {:else}<div class="deck"><Yes of={now!} press="Approve revision {s!.rev}" hold="Hold to approve revision {s!.rev}" disabled={!act.ready || !seen.ready || (marking && !old && !before.current?.error)} onyes={approve} /><p>Nobody can change revision {s!.rev} after that.</p></div>{/if}
            {:else}<p class="dim">It has no checks yet, so it can not be approved. Your agent is still writing.</p>{/if}
          </section>
        {/if}
        {#if !drafted || its.length}
          <section class={{ part: drafted }}><h2>Missions{#if its.length > 8}<span class="count">{its.length}</span>{/if}</h2>
            <Load of={[missions.current]}>
              {#if its.length}
                <p class="dim">{landed} of {its.filter((t) => t.state !== 'CANCELED' && t.state !== 'REJECTED').length} landed</p>
                <Rows rows={its} id={(t) => t.task_key} first={8} look="tasks">
                  {#snippet row(t)}<a class="row" href={href(slug, 'task', t.task_key)}><Sign task={t} /><span class="what"><b><Marked text={t.title} /></b><small>{sentence(t)}</small></span></a>{/snippet}
                </Rows>
              {:else}<p class="dim">None yet. An agent plans them next.</p>{/if}
            </Load>
          </section>
        {/if}
        <details class="part"><summary class="gold">All revisions and who approved</summary>
          <ul class="revs">{#each s!.revisions.toReversed() as r (r.rev)}<li><a class="link" href={href(slug, 'plan', plan, r.rev)} aria-current={r.rev === s!.rev ? 'true' : undefined}>Revision {r.rev}</a> <small>{r.status === 'DRAFT' ? 'a draft' : r.approved_at ? `approved ${when(r.approved_at)}` : 'replaced by a newer one'}</small></li>{/each}</ul>
          {#if s!.approved_by}<p><small>Revision {s!.rev} was approved by <Marked text={s!.approved_by} />.{#if s!.approval_note} <Marked text={s!.approval_note} />{/if}</small></p>{/if}
        </details>
      </aside>
    </div>
  </Load>
</Page>

<style>
  .lead b { color: var(--ink); font-weight: 560; }
  .split li { padding: 4px 0; line-height: 1.6; overflow-wrap: anywhere; }
  .dot { position: relative; padding-left: 18px !important; }
  .dot::before { content: ""; position: absolute; left: 0; top: 1.06em; width: 5px; height: 5px; border-radius: 50%; background: #6d675b; }
  h2 small { margin-left: 8px; font-weight: 400; }
  .req { margin-top: 16px; scroll-margin: 120px; }
  h3 { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 10px; margin: 0 0 2px; font-size: 1rem; font-weight: 560; }
  .req li { display: grid; grid-template-columns: 10px minmax(0, 1fr); gap: 12px; }
  .req .ball { margin-top: 8px; }
  .kind::before { content: "· "; }
  .from { font-size: .9375rem; line-height: 1.5; }
  .from :global(li) { display: block; }
  summary { cursor: pointer; min-height: 32px; padding: 6px 0; }
  .deck p { font-size: .875rem; color: var(--dim); }
  .revs a { display: inline-block; padding: 6px 0; }
  .switch { position: relative; display: flex; align-items: center; gap: 12px; min-height: 44px; }
  .switch input { position: absolute; opacity: 0; width: 44px; height: 44px; margin: 0; cursor: pointer; }
  .switch span { flex: none; position: relative; width: 36px; height: 20px; border-radius: 10px; background: #3a3831; transition: background 200ms; }
  .switch span::after { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--ink); transition: transform 260ms var(--ease), background 200ms; }
  .switch input:checked + span { background: var(--gold); }
  .switch input:checked + span::after { transform: translateX(16px); background: var(--on); }
  .switch input:focus-visible + span { outline: 2px solid var(--gold); outline-offset: 3px; }
</style>
