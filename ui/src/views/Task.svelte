<script lang="ts">
  import { untrack } from 'svelte';
  import Answer from '../components/Answer.svelte';
  import Checks from '../components/Checks.svelte';
  import Diff from '../components/Diff.svelte';
  import File from '../components/File.svelte';
  import Landed from '../components/Landed.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Moved from '../components/Moved.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import { glowOf } from '../components/Sign.svelte';
  import Vista from '../components/Vista.svelte';
  import Words from '../components/Words.svelte';
  import Fate from '../components/Fate.svelte';
  import { Seen, movedOn, useAct } from '../lib/act.svelte.ts';
  import { client } from '../lib/client.ts';
  import { diff } from '../lib/diff.ts';
  import { marksText } from '../lib/marks.ts';
  import { onlyPart } from '../lib/pages.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { Reading } from '../lib/reading.svelte.ts';
  import { fileQuery, specQuery, taskQuery, wholeFileQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { Decision, TaskBundle } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import { asking, many, passed, sentence, upper, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  // The page is made again for another task, so this never changes here.
  const key = untrack(() => router.route.key!);
  const query = useQuery(() => taskQuery(slug, key));
  const t = $derived(query.current?.data?.task ?? null);
  const hash = $derived(t?.artifact_hash ?? null);
  const plan = useQuery(() => (t ? specQuery(slug, t.spec_key, t.rev) : null));

  const file = useQuery(() => (hash ? fileQuery(slug, key, hash) : null));
  const work = $derived(file.current?.data ?? null);
  const whole = useQuery(() => (reading.open && work?.text != null && (work.lines ?? 0) > work.text.split('\n').length - 1 && hash ? wholeFileQuery(slug, key, hash) : null));
  const reading: Reading = new Reading(() => work, () => whole.current);

  const active = $derived(t?.state === 'OPEN' || t?.state === 'NEEDS_ATTENTION');
  const drift = $derived(active && !!t?.spec_drift_flag);
  const asks = $derived(t?.state === 'NEEDS_ATTENTION' && !drift ? t.attention : null);
  const question = $derived(t && active && !drift ? asking(t) : null);
  const answered = $derived(t?.questions.filter((q) => q.answer !== null) ?? []);
  const failed = $derived(t?.checks.some((c) => c.status === 'FAILED') ?? false);
  const canAccept = $derived(t?.state === 'OPEN' && !!hash && !t.needs_new_work && !drift && !question);
  const story = $derived(!t ? '' : t.state === 'CANCELED' ? 'It drifts now. Its story can still be read.' : t.state === 'REJECTED' ? 'You gave it no light. Its story can still be read.'
    : t.state === 'DELIVERED' ? (passed(t) === t.checks.length ? 'It was said, and then it was shown.' : 'You trusted it. Trust is not light, so its planets stay dark.')
      : drift ? 'It flies to a star that is not the same any more. You decide where it goes.' : question ? 'It flies on, but it can not cross the horizon without your answer.' : t.needs_new_work ? 'The next launch starts from your words.' : !hash ? 'Until then it is only an intention.'
        : asks ? 'All other light is here. This part only you can see.' : failed ? 'Somebody said “done”. The light said no.' : 'Somebody said “done”. Not all the light has arrived.');

  // The changed plan: the newest approved one.
  const newest = useQuery(() => (drift && t ? specQuery(slug, t.spec_key, null) : null));
  const to = $derived(newest.current?.data?.revisions.findLast((r) => r.status === 'APPROVED')?.rev ?? null);

  const act = useAct();
  /** All that a decision would be about. A result can come in, or fail, for the same work. */
  const facts = (x: TaskBundle): string => JSON.stringify([x.state, x.rev, x.spec_drift_flag, x.artifact_hash, x.needs_new_work, asking(x), x.attention?.attention_key ?? null, x.checks.map((c) => [c.ac_key, c.status, c.result?.att_key ?? null])]);
  // Of a changed plan also the revision it would move to: that one can change while the question stays the same.
  const now = $derived(!t || (drift && to === null) ? null : `${facts(t)}${drift ? to : ''}`);
  const seen = new Seen(() => query.current, () => now);
  let window_ = $state<'fate' | 'change' | 'reject' | 'accept' | 'cancel' | null>(null);
  let words = $state('');
  const stopped = $derived(seen.changed && !act.busy ? 'This probe moved while you were writing. Turn back and look again.' : '');
  function done(): void {
    window_ = null;
    words = '';
    seen.again();
    scrollTo(0, 0);
    void focusTitle();
  }
  async function send(...args: Parameters<typeof act.run>): Promise<boolean> {
    const worked = await act.run(...args);
    if (worked) done();
    return worked;
  }
  const resolve = (decision: Decision, said: string, more: { comment?: string; to_rev?: number; ac_keys?: string[] } = {}): Promise<boolean> => {
    const { attention_key } = t!.attention!;
    return send((o) => client.api.resolveAttention(slug, attention_key, { decision, ...more, confirm: true }, o), () => said);
  };
  /** The address of this action has no version in it, so the version is looked at right before. */
  const accept = (comment: string): Promise<boolean> => {
    const read = facts(t!);
    return send((o) => client.api.acceptTask(slug, key, { comment, confirm: true }, o), () => 'It crossed in the dark, on your word.', async () => {
      if (facts(await client.api.getTask(slug, key)) !== read) throw movedOn('This probe');
    });
  };
  const answer = (words: string): Promise<boolean> => {
    const read = JSON.stringify(question);
    return send((o) => client.api.answerTask(slug, key, { answer: words, confirm: true }, o), () => 'Your answer stays with the probe.', async () => {
      if (JSON.stringify(asking(await client.api.getTask(slug, key))) !== read) throw movedOn('This probe');
    });
  };
  let silent = $state(false);
  const cancel = (reason: string): Promise<boolean> => send((o) => client.api.cancelTask(slug, key, { reason, confirm: true }, o), () => 'It drifts now.');

  // Which checks of the changed plan this task gets.
  const target = useQuery(() => (drift && t && to !== null ? specQuery(slug, t.spec_key, to) : null));
  const next = $derived(target.current?.data?.reqs.flatMap((r) => r.criteria.map((c) => ({ ...c, title: r.title }))) ?? []);
  const had = $derived(new Map(t?.criteria.map((c) => [c.lineage_id, c])));
  const gone = $derived(t?.criteria.filter((c) => !next.some((n) => n.lineage_id === c.lineage_id)) ?? []);
  /** What somebody ticked themselves. All others follow the old checks. */
  let ticked = $state<Record<string, boolean>>({});
  const chosen = $derived(next.filter((c) => ticked[c.ac_key] ?? had.has(c.lineage_id)).map((c) => c.ac_key));
  const least = $derived(Math.max(1, t?.criteria.length ?? 1));
</script>

<Page title={t?.title ?? key}>
  {#snippet sky()}{#if t}<Vista of="probe" glow={glowOf(t)} />{/if}{/snippet}
  {#snippet path()}<p class="path">{#if t}<a href={href(slug, 'plan', t.spec_key)}><Marked text={plan.current?.data?.title ?? t.spec_key} /></a>{:else}<a href={href(slug, 'plans')}>Stars</a>{/if}<span class="mono">{key}{#if t}, for cycle {t.rev}{/if}</span></p>{/snippet}
  {#snippet about()}{#if t}<p class="lead"><b>{sentence(t)}.</b> {story}</p>{/if}{/snippet}
  <Load of={[query.current]}>
    {const task = $derived(t!)}
    <div class="split">
      <div>
        <section class="part"><h2>What has to come to light</h2><Checks {slug} {task} yes={task.grant?.approved_by} /></section>
        {#if query.current!.data!.words && task.state !== 'CANCELED'}<section class="part"><h2>What you said</h2><p class="said"><Marked text={query.current!.data!.words} /></p></section>{/if}
        {#if answered.length}<section class="part"><h2>What it asked you</h2>
          {#each answered as q (q.at)}<div class="qa"><p class="said"><Marked text={q.text} /></p><small><Marked text={q.by} />, {when(q.at)}</small><p class="said mine"><Marked text={q.answer!} /></p><small>You, {when(q.answered_at!)}</small></div>{/each}</section>{/if}
        {#if hash}
          <section class="part"><h2>What came back</h2>
            {#if work?.summary}<p class="said gap"><Marked text={work.summary} /></p>{/if}
            <Load of={[file.current]}>{#if work}<File file={work} uri={task.artifact_uri ?? ''} {reading} whole={whole.current} />{/if}</Load>
          </section>
        {/if}
        <section class="part"><h2>Why it was sent</h2><p class="said">{#if task.description}<Marked text={task.description} />{:else}<span class="dim">Nobody wrote it down.</span>{/if}</p></section>
        {#if query.current!.data!.launches.length}
          <section class="part"><h2>Launches</h2><p class="dim">Each launch is one exact version of the work. Every launch starts in the dark.</p>
            <Rows rows={query.current!.data!.launches.toReversed()} id={(l) => `${l.at}${l.hash}`} first={5} look="launches">
              {#snippet row(l)}
                {const last = $derived(l.results.filter((r) => r.void_reason !== 'SUPERSEDED'))}
                {const bad = $derived(last.findLast((r) => r.status !== 'PASS'))}
                <time datetime={l.at}>{upper(when(l.at))}</time>
                <div><span class="mono">{l.hash}</span><br /><small>Launched by <Marked text={l.by} />. {#if bad}Eclipsed: <Marked text={bad.summary ?? 'no words came with it'} />{:else if last.length}{many(last.length, 'signal')} arrived.{:else}No light yet.{/if}</small></div>
              {/snippet}
            </Rows>
          </section>
        {/if}
        {#if task.grant}
          <section class="part"><h2>Past the horizon</h2><p><Landed grant={task.grant} />, {when(task.grant.issued_at)}. <a class="link" href={href(slug, 'records', task.grant.grant_key)}>See it there, {task.grant.grant_key}</a></p></section>
        {/if}
      </div>
      <aside class={{ first: drift || !!question }}>
        {#if !window_}<Answer {act} onsent={done} />{/if}
        {#if active}
          {#if seen.changed && !act.busy && !act.unknown && !window_}<Moved {seen} what="This probe" />
          {:else if drift}
            <h2>Its star changed</h2>
            <p class="dim">This probe was sent to cycle {task.rev}. Choose what it has to bring to light now. What came back before does not count any more.</p>
            <Load of={[newest.current, target.current]}>
              <form onsubmit={(e) => { e.preventDefault(); void resolve('REPIN_SPEC', `It flies to cycle ${to}. It needs a new launch.`, { to_rev: to!, ac_keys: chosen }); }}>
                <fieldset><legend>What cycle {to} asks for</legend>
                  <Rows rows={next} id={(c) => c.ac_key} first={20}>
                    {#snippet row(c)}
                      {const was = $derived(had.get(c.lineage_id))}
                      <label class="tick"><input type="checkbox" checked={chosen.includes(c.ac_key)} onchange={(e) => (ticked[c.ac_key] = e.currentTarget.checked)} />
                        <span><Diff parts={was ? diff(was.description, c.description) : [{ text: c.description, kind: 'new' }]} /><br /><small><Marked text={c.title} /></small></span></label>
                    {/snippet}
                  </Rows>
                </fieldset>
                {#if gone.length}<p class="dim">Gone from this star: {#each gone as c, i (c.ac_key)}{i ? ', ' : ''}<del><Marked text={c.description} /></del>{/each}</p>{/if}
                {#if chosen.length < least}<p class="gold" role="status">Choose at least {least}, as many as it had.</p>{/if}
                <button class="primary" disabled={!act.ready || !seen.ready || chosen.length < least}>{act.busy ? 'On its way…' : `Send it to cycle ${to}`}</button>
              </form>
            </Load>
          {:else if question}
            <h2>It asks you</h2>
            <p class="said q"><Marked text={question.text} /></p><p><small>Asked by <Marked text={question.by} />, {when(question.at)}</small></p>
            <form onsubmit={(e) => { e.preventDefault(); silent = !words.trim(); if (silent) (e.currentTarget as HTMLFormElement).querySelector('textarea')!.focus(); else void answer(words.trim()); }} novalidate>
              <label for="answer">Your answer</label>
              <textarea id="answer" maxlength="2000" value={words} oninput={(e) => { words = e.currentTarget.value; silent = false; }} readonly={act.busy || act.unknown} aria-invalid={silent} aria-describedby={silent ? 'answer-empty' : undefined}></textarea>
              {#if silent}<p class="bad" id="answer-empty" role="alert">Silence says nothing. Write a few words.</p>{/if}
              <button class="primary" disabled={!act.ready || !seen.ready}>{act.busy ? 'On its way…' : 'Answer it'}</button>
            </form>
          {:else if asks}
            <h2>Do you see it?</h2>
            {#each task.checks.filter((c) => c.kind === 'HUMAN') as c (c.ac_key)}<p><Marked text={c.description} /></p>{/each}
            {#if work?.text != null && !reading.differs && (!reading.complete || reading.marks)}
              <p class="gold">{#if !reading.complete}{onlyPart(reading.on, reading.total)}{/if} {#if reading.marks}{marksText(reading.marks, reading.cut ? 'This part has' : 'The work has', 'It also has', false)}{/if}</p>
            {/if}
            {#if reading.differs}<p class="bad">The copy here is not the work that came back, so your yes would fall on something you did not see.</p>{/if}
            <div class="deck"><button class="primary" disabled={!act.ready || !seen.ready} onclick={() => (window_ = 'fate')}>Say what you see</button></div>
          {:else}
            <h2>Nothing waits for your eyes</h2>
            <p class="dim">{task.needs_new_work || failed ? 'It has to launch again.' : hash ? 'The missing signal has to arrive first.' : 'It has to launch first.'}</p>
          {/if}
          <div class="quiet">
            {#if canAccept}<button class="flat" disabled={!act.ready || !seen.ready} onclick={() => (window_ = 'accept')}>Let it cross in the dark</button>{/if}
            {#if !asks || question}<button class="flat stop" disabled={!act.ready || !seen.ready} onclick={() => (window_ = 'cancel')}>Let it drift</button>{/if}
          </div>
        {:else}<h2>Nothing waits for your eyes</h2><p class="dim">Its journey is over.</p>{/if}
      </aside>
    </div>
  </Load>
</Page>

{#if window_ && t}
  {const close = () => { window_ = null; }}
  {const back = () => { window_ = window_ && asks && !question && !(act.error && !act.unknown) ? 'fate' : null; }}
  {#if window_ === 'fate'}
    <Fate {act} title="Do you see it?" of={now!} press="I see it, give it light" hold="Hold to give it light" note="You approve this work, exactly as it is now." ready={act.ready && seen.ready} unread={reading.differs || !work} {stopped} onyes={() => resolve('APPROVE', 'You saw it, and it crossed the horizon.')} onclose={close}
      ways={[{ name: 'Launch it again', text: 'It is still dark. The next launch starts from your words.', go: () => (window_ = 'change') }, { name: 'Let it burn up', text: 'You reject it. It never counts.', stop: true, go: () => (window_ = 'reject') }, { name: 'Let it drift', text: 'Nobody waits for it any more.', stop: true, go: () => (window_ = 'cancel') }]}>
      {#each t.checks.filter((c) => c.kind === 'HUMAN') as c (c.ac_key)}<p><Marked text={c.description} /></p>{/each}</Fate>
  {:else if window_ === 'change'}
    <Words {act} title="What did you not see?" ask="The next launch starts from exactly these words" bind:words {stopped} send="Launch again" back="Turn back" onsend={(comment) => resolve('REQUEST_REVISION', 'Sent. The next launch starts from your words.', { comment })} onclose={back} />
  {:else if window_ === 'reject'}
    <Words {act} title="Let it burn up?" ask="Why? You can stay silent" optional bind:words {stopped} send="Let it burn up" danger back="Turn back" onsend={(comment) => resolve('REJECT', 'It burned up. It never counts.', comment ? { comment } : {})} onclose={back}><p>You reject this task. It ends here and never counts. If you want it another way, ask for a new launch instead.</p></Words>
  {:else if window_ === 'accept'}
    <Words {act} title="Let it cross in the dark?" ask="Why do you trust it?" bind:words {stopped} send="Let it cross in the dark" back="Turn back" onsend={accept} onclose={close}>
      <p>You accept this task without proof. It is complete then, but its planets stay dark: trust is not light. The horizon remembers it as your word, with what was missing:</p>
      <ul>{#each t.checks.filter((c) => c.status !== 'PASSED') as c (c.ac_key)}<li><Marked text={c.description} /> <small>{c.status === 'FAILED' ? 'Eclipsed' : 'Never shown'}</small></li>{/each}</ul>
      <p>This is launch <span class="mono">{hash}</span></p></Words>
  {:else}
    <Words {act} title="Let it drift away?" ask="Why?" bind:words {stopped} send="Let it drift" danger back="Keep it flying" onsend={cancel} onclose={back}><p>You cancel this task. Nobody waits for it any more, and it never counts. Its story can still be read.</p></Words>
  {/if}
{/if}

<style>
  .said { white-space: pre-wrap; overflow-wrap: anywhere; }
  .gap { margin-bottom: 16px; }
  .q { margin-top: 12px; padding-left: 16px; border-left: 1px solid var(--gold); font-size: 1.125rem; }
  .qa + .qa { margin-top: 24px; }
  .mine { margin-top: 10px; padding-left: 16px; border-left: 1px solid var(--gold); }
  .qa .mine + small { margin-left: 17px; }
  .part :global(.launches li:not(.more)) { padding: 9px 0; }
  time { color: var(--dim); font-size: .875rem; }
  .quiet { display: flex; flex-wrap: wrap; margin-top: 22px; }
  .quiet button:first-child { margin-left: -12px; }
  form { display: grid; gap: 12px; margin-top: 14px; }
  legend { padding: 0; font-weight: 560; }
  .tick { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 10px; min-height: 44px; padding: 8px 0; overflow-wrap: anywhere; }
  .tick input { width: 20px; height: 20px; margin: 2px 0 0; }
  del { color: #e0938c; }
  ul { margin: 0 0 14px; }
</style>
