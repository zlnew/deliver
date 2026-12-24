<script lang="ts">
  import { onDestroy } from 'svelte';
  import Dialog from '../components/Dialog.svelte';
  import Exact from '../components/Exact.svelte';
  import Facts from '../components/Facts.svelte';
  import Legend from '../components/Legend.svelte';
  import PageHead from '../components/PageHead.svelte';
  import Pane from '../components/Pane.svelte';
  import Info from '../components/Info.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Receipt from '../components/Receipt.svelte';
  import Row from '../components/Row.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Why from '../components/Why.svelte';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { label, plural } from '../lib/copy.ts';
  import { IN_FLIGHT, byUrgency } from '../lib/domain.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { attentionQuery, doctorQuery, grantsQuery, outboxQuery, projectQuery, projectsQuery, specsQuery, tasksQuery, webhooksQuery } from '../lib/resources.ts';
  import { href } from '../lib/router.svelte.ts';
  import type { GrantMode, Project } from '../lib/types.ts';

  let { slug }: { slug: string } = $props();
  const project = useQuery(() => projectQuery(slug));
  const projects = useQuery(projectsQuery);
  const queue = useQuery(() => attentionQuery(slug, 'OPEN'));
  const specs = useQuery(() => specsQuery(slug));
  const grants = useQuery(() => grantsQuery(slug));
  const tasks = useQuery(() => tasksQuery(slug));
  const outbox = useQuery(() => outboxQuery(slug));
  const hooks = useQuery(() => webhooksQuery(slug));
  const doctor = useQuery(() => doctorQuery(slug));

  const MODES: GrantMode[] = ['AUTO', 'HUMAN_APPROVED', 'HUMAN_OVERRIDE'];
  const tiles = (p: Project) => [
    { name: 'Needs review', n: p.stats.open_attention, tone: 'gold', href: href(slug, 'attention') },
    { name: 'Ready to start', n: p.stats.by_state.READY ?? 0, tone: '', href: href(slug, 'tasks', [], { state: 'READY' }) },
    { name: 'In progress', n: IN_FLIGHT.reduce((sum, s) => sum + (p.stats.by_state[s] ?? 0), 0), tone: 'spec', href: href(slug, 'tasks', [], { state: 'ACTIVE' }) },
    { name: 'Completed', n: p.stats.by_state.DELIVERED ?? 0, tone: 'ok', href: href(slug, 'tasks', [], { state: 'DELIVERED' }) },
  ];
  const drafts = $derived((specs.current?.data ?? []).flatMap((s) => s.revisions.filter((r) => r.status === 'DRAFT').map((r) => ({ ...s, rev: r.rev }))));
  const waiting = $derived([...(queue.current?.data ?? [])].sort(byUrgency));

  const count = (status: string): number => (outbox.current?.data ?? []).filter((o) => o.status === status).length;
  const failed = $derived(count('DEAD'));
  const delivery = $derived([[failed, 'failed'], [count('PENDING'), 'waiting'], [count('DELIVERING'), 'sending']].filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(' · ') || 'All messages arrived');
  const off = $derived((hooks.current?.data ?? []).length > 0 && (hooks.current?.data ?? []).every((h) => !h.enabled));

  const healthy = $derived(doctor.current?.data ? doctor.current.data.quick_check === 'ok' && doctor.current.data.grant_chain_ok : null);
  const health = $derived(doctor.current?.error && !doctor.current.data ? 'Unknown' : healthy === null ? 'Checking' : healthy ? (doctor.current?.data?.outbox.DEAD ? plural(doctor.current.data.outbox.DEAD, 'problem') : 'All good') : 'Problem found');

  /** The project list is there before this page is. Its counts tell how much room the lists below
   *  will take, so the skeleton has the same height as the content and nothing moves. */
  const known = $derived((project.current?.data ?? projects.current?.data?.find((p) => p.slug === slug))?.stats);
  const expectRows = $derived(Math.min(3, known?.open_attention ?? 3));
  const expectDrafts = $derived(known?.draft_specs ?? 0);
  const expectReceipt = $derived((known?.by_state.DELIVERED ?? 1) > 0);
  /** Each panel appears in one step: its parts come from different requests. */
  const actionReady = $derived(specs.current?.data !== undefined || specs.current?.error != null);
  const summaryReady = $derived(tasks.current?.data !== undefined || tasks.current?.error != null);

  let dialog = $state<'health' | 'export' | null>(null);
  // The report is a file, not a cached resource: opening the dialog forgets the last one, so a new
  // one is read each time.
  const reportKey = $derived(`${slug}/export`);
  function openReport(): void {
    queries.forget(reportKey);
    dialog = 'export';
  }
  const report = useQuery(() => (dialog === 'export' ? { key: reportKey, tags: ['tasks', 'specs', 'grants'], fetch: (signal: AbortSignal) => client.api.exportMarkdown(slug, { signal }) } : null));
  let url: string | null = null;
  const download = $derived.by(() => {
    if (url) URL.revokeObjectURL(url);
    // Never an old report under the name of a new one.
    const text = report.current?.certain ? report.current.data : undefined;
    url = text === undefined ? null : URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    return url;
  });
  onDestroy(() => url && URL.revokeObjectURL(url));
</script>

<Pane name="{slug}/pulse">
  <PageHead title="Overview" lead={notice.why || 'Where this project stands right now.'}>
    {#snippet actions()}
      <button class={['health', { bad: healthy === false }]} onclick={() => (dialog = 'health')}>System: {health}</button>
      <button disabled={!connection.canWrite} onclick={openReport}>Export report</button>
    {/snippet}
  </PageHead>
  <QueryView query={project.current} what="the counts">
    {#snippet skeleton()}<Skeleton shape="tiles" />{/snippet}
    {#snippet children(p)}
      <div class="tiles">
        {#each tiles(p) as t (t.name)}<a class="well" href={t.href}><span>{t.name}</span><b class={t.tone}>{t.n}</b></a>{/each}
      </div>
    {/snippet}
  </QueryView>
  <div class="pair">
    <section class="panel" aria-labelledby="pending-title">
      <h2 id="pending-title">Waiting for you</h2>
      {#if expectRows}<Legend />{/if}
      {#snippet waitingSkeleton()}
        <div class="waiting">{#each { length: expectRows } as _, i (i)}<div class="ghost row"></div>{/each}</div>
        {#if expectRows}<div class="ghost button"></div>{/if}
        {#each { length: expectDrafts } as _, i (i)}<div class="ghost draft"></div>{/each}
        {#if !expectRows && !expectDrafts}<div class="ghost line"></div>{/if}
      {/snippet}
      <QueryView query={queue.current} what="the list" skeleton={waitingSkeleton}>
        {#snippet children(_data)}
          {#if !actionReady}<div aria-hidden="true" class="hold">{@render waitingSkeleton()}</div>
          {:else}
            {#if waiting.length}
              <ul class="waiting">
                {#each waiting.slice(0, 3) as r (r.attention_key)}
                  <li><Row id={r.attention_key} taskKey={r.task_key} title={r.task_title} gates={r.gates} code={r.reasons[0]?.code ?? ''} badge="{label(r.reasons[0]?.code ?? '')}{r.reasons.length > 1 ? ` +${r.reasons.length - 1} more` : ''}" href={href(slug, 'attention', [r.attention_key])} /></li>
                {/each}
              </ul>
              <a class="button primary" href={href(slug, 'attention')}>Review {plural(waiting.length, 'item')}</a>
            {/if}
            {#each drafts as d (d.spec_key)}
              <div class="well draft"><span><strong>{d.title}</strong><small>Version {d.rev} is a draft</small></span><a class="button" href={href(slug, 'specs', [d.spec_key], { rev: String(d.rev) })}>Read the draft</a></div>
            {/each}
            {#if !waiting.length && !drafts.length}<p>Nothing is waiting for you.</p>{/if}
          {/if}
        {/snippet}
      </QueryView>
    </section>
    <section class="panel" aria-labelledby="delivery-title">
      <h2 id="delivery-title">Finished work<Info id="grant" /></h2>
      {#snippet summarySkeleton()}
        <div class="stack rule modes">{#each MODES as m (m)}<div class="spread">{label(m)}<b class="ghost num"></b></div>{/each}</div>
        {#if expectReceipt}<div class="stack latest"><h3>Latest receipt</h3><div class="ghost slip"></div></div>{:else}<div class="ghost line"></div>{/if}
      {/snippet}
      <QueryView query={grants.current} what="the receipts" skeleton={summarySkeleton}>
        {#snippet children(all)}
          {const latest = $derived(all.at(-1))}
          {#if !summaryReady}<div aria-hidden="true" class="hold">{@render summarySkeleton()}</div>
          {:else}
            <div class="stack rule modes">{#each MODES as m (m)}<div class="spread">{label(m)}<b class="mono">{all.filter((g) => g.mode === m).length}</b></div>{/each}</div>
            {#if latest}<div class="stack latest"><h3>Latest receipt</h3><Receipt {slug} level="h4" grant={latest} source={grants.current} title={tasks.current?.data?.find((t) => t.task_key === latest.task_key)?.title ?? 'Finished task'} spec={specs.current?.data?.find((s) => s.spec_key === latest.spec_key)?.title ?? 'Spec'} /></div>
            {:else}<p class="dim">Nothing is finished yet.</p>{/if}
          {/if}
        {/snippet}
      </QueryView>
      <div class="spread rule messages">
        <div><h3>Messages to other systems</h3><p class={failed ? 'bad' : 'dim'}>{off ? 'Turned off. ' : ''}{outbox.current?.data ? delivery : 'Checking'}</p></div>
        <a class="link" href={href(slug, 'ledger', ['webhooks'])}>See messages</a>
      </div>
    </section>
  </div>
</Pane>

{#if dialog === 'health'}
  <Dialog title="System: {health}" onclose={() => (dialog = null)}>
    <QueryView query={doctor.current} what="system health" inline>
      {#snippet skeleton()}<Skeleton shape="lines" count={3} />{/snippet}
      {#snippet children(d)}
        <p>Deliver tested itself just now. This covers all projects.</p>
        <Facts rows={[
          { name: 'Stored data', text: d.quick_check === 'ok' ? 'Good' : 'Damaged', note: d.quick_check === 'ok' ? 'Everything that was saved can be read.' : 'Some of what was saved cannot be read.' },
          { name: 'Receipts', text: d.grant_chain_ok ? 'Good' : 'Changed', note: d.grant_chain_ok ? 'No receipt was changed or removed.' : 'At least one receipt was changed or removed.', term: 'chain' },
          { name: 'Messages to other systems', text: `${d.outbox.DEAD} failed, ${d.outbox.PENDING} waiting`, note: d.outbox.DEAD ? 'Open Records, then Notifications, to send the failed ones again.' : 'Nothing failed.' },
        ]} />
        {#if healthy === false}<p>Do not approve anything important now. Tell the person who gave you access.</p>{/if}
      {/snippet}
    </QueryView>
  </Dialog>
{:else if dialog === 'export'}
  <Dialog title="Export report" onclose={() => (dialog = null)} footer={report.current?.error && !connection.lost ? undefined : exportFooter}>
    <QueryView query={report.current} what="the report" inline>
      {#snippet skeleton()}<Skeleton shape="lines" count={3} />{/snippet}
      {#snippet children(text)}
        <p>One text file about this project, in plain words. You can open it in any text editor, or send it to somebody.</p>
        <Facts rows={[
          { name: 'Specs', text: `${plural(specs.current?.data?.length ?? 0, 'spec')} with all versions and checks` },
          { name: 'Tasks', text: `${plural(tasks.current?.data?.length ?? 0, 'task')} with check results` },
          { name: 'Receipts', text: plural(grants.current?.data?.length ?? 0, 'receipt') },
          { name: 'File name', text: `${slug}-report.md` },
        ]} />
        <Exact what="text" caption="The text of the report, exactly as in the file" data={text} query={report.current} />
      {/snippet}
    </QueryView>
  </Dialog>
{/if}
{#snippet exportFooter()}
  {#if download}<a class="button primary" download="{slug}-report.md" href={download}>Download the report</a>
  {:else if connection.lost}<Why />{/if}
{/snippet}

<style>
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr)); gap: var(--sp3); }
  .tiles a { overflow-wrap: normal; display: grid; gap: var(--sp2); padding: var(--sp4); transition: border-color var(--t-fast); }
  .tiles a:hover { border-color: var(--rim); }
  .tiles b { font: 1.5rem/1.2 var(--mono); }
  .draft { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp2); }
  .draft > span { display: grid; flex: 1 1 7.5rem; }
  @media (max-width: 767px) { .pair > .panel { padding-inline: var(--sp3); } }
  @media (max-width: 1023px) { .messages { display: grid; justify-items: start; } }
  .health { min-width: 10.5rem; }
  @container app (max-width: 18rem) { .health { min-width: 0; } }
  .modes { gap: var(--sp2); }
  .hold { display: grid; gap: var(--sp4); }
  .ghost { border-radius: 8px; background: rgba(242, 236, 222, .05); }
  .ghost.row + .ghost.row { box-sizing: content-box; border-top: 1px solid var(--line); }
  .ghost.row { height: 4.65rem; border-radius: 0; background: linear-gradient(rgba(242, 236, 222, .07) 0 0) 0 40% / 55% 12px no-repeat; }
  .ghost.button { height: 44px; }
  .ghost.draft { height: 70px; }
  .ghost.line { height: 1.42em; }
  .ghost.num { width: 1ch; height: 1em; }
  .ghost.slip { height: 11.2rem; }
  .waiting { border-top: 1px solid var(--line); font-size: var(--list); }
  .waiting li + li { border-top: 1px solid var(--line); }
  .waiting :global(a) { padding-inline: var(--sp1); margin-inline: calc(-1 * var(--sp1)); border-radius: 6px; }
  .panel :global(.receipt) { padding: var(--sp3) var(--sp3) var(--sp1); }
  @media (min-width: 768px) { .tiles { gap: var(--sp4); } }
</style>
