<script lang="ts">
  import { slide } from 'svelte/transition';
  import Board from '../components/Board.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import FileNotice from '../components/FileNotice.svelte';
  import Facts from '../components/Facts.svelte';
  import GateStrip from '../components/GateStrip.svelte';
  import PendingBanner from '../components/PendingBanner.svelte';
  import Proof from '../components/Proof.svelte';
  import QueryView from '../components/QueryView.svelte';
  import ReviewDialog from '../components/ReviewDialog.svelte';
  import Row from '../components/Row.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Why from '../components/Why.svelte';
  import Stamp from '../components/Stamp.svelte';
  import Ticket from '../components/Ticket.svelte';
  import { changedCopies } from '../lib/changed.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { DECIDED, dateTime, label } from '../lib/copy.ts';
  import { reasonList, who } from '../lib/facts.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import { byUrgency, fileDiffers, matches } from '../lib/domain.ts';
  import { ms } from '../lib/motion.ts';
  import type { Shown } from '../lib/preview.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { attentionDetailQuery, attentionQuery, projectQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { AttentionRow, Decision, ReasonCode } from '../lib/types.ts';
  import { desktop, focusOn, keepFirst, pendingDecisions, showFile } from '../lib/ui.svelte.ts';

  let { slug }: { slug: string } = $props();

  const params = $derived(router.route.params);
  const status = $derived(params['status'] === 'RESOLVED' ? 'RESOLVED' : 'OPEN');
  const q = $derived(params['q'] ?? '');
  const reason = $derived(params['reason'] ?? '');
  const filtering = $derived(status === 'RESOLVED' || q.trim() !== '' || reason !== '');
  const listHref = $derived(href(slug, 'attention', [], params));

  const queue = useQuery(() => attentionQuery(slug, status));
  const titles = useTitles(() => slug);
  const project = useQuery(() => projectQuery(slug));
  const rows = $derived(
    (queue.current?.data ?? [])
      .filter((r) => matches(q, r.task_key, r.attention_key, r.task_title, ...r.reasons.map((x) => label(x.code))) && (!reason || r.reasons.some((x) => x.code === reason)))
      .sort(status === 'OPEN' ? byUrgency : (a, b) => (b.resolved_at ?? '').localeCompare(a.resolved_at ?? '')),
  );
  const chosen = $derived(router.route.path[0] ?? null);
  const autoOpen = keepFirst();
  const selected = $derived(chosen ?? (desktop.current && status === 'OPEN' ? autoOpen(rows.map((r) => r.attention_key)) : null));
  const row = $derived(rows.find((r) => r.attention_key === selected));
  const opened = useQuery(() => (selected ? attentionDetailQuery(slug, { attention_key: selected, task_key: row?.task_key ?? '' }) : null));
  const waiting = $derived(pendingDecisions.list.filter((p) => p.slug === slug));

  const REASONS: ReasonCode[] = ['SPEC_DRIFT', 'GATE_FAILED', 'FLAG_NOT_ALLOWED', 'LOW_RISK_REQUIRED', 'AMBIGUITY_FLAGGED', 'MISSING_EVIDENCE', 'STALE_EVIDENCE', 'EVAL_BORDERLINE', 'HUMAN_CRITERION', 'TRIES_USED'];
  const badgeOf = (r: AttentionRow): string => `${label(r.reasons[0]?.code ?? '')}${r.reasons.length > 1 ? ` +${r.reasons.length - 1} more` : ''}`;
  const clear = (): void => router.setParams({ q: '', reason: '', status: '' });
  const back = (): void => router.back(listHref);

  /** How much of the file is shown and which page of it, for this version of this file only. Another
   *  one starts folded. */
  let asked = $state<{ of: string; shown: Shown; page: number }>({ of: '', shown: 'start', page: 0 });
  const version = $derived(`${opened.current?.data?.attention_key}/${opened.current?.data?.task.artifact_hash}`);
  const shown = $derived(asked.of === version ? asked.shown : 'start');
  const page = $derived(asked.of === version ? asked.page : 0);
  const show = (next: Shown): void => { asked = { of: version, shown: next, page: next === shown ? page : 0 }; };
  const turn = (next: number): void => { asked = { of: version, shown, page: next }; };

  let review = $state<{ start?: Decision } | null>(null);
  function decided(): void {
    // The next open item is selected on a wide screen; on a phone the list comes back.
    router.go(href(slug, 'attention', [], params), { replace: true });
    void focusOn('[data-row]', 'main h1');
  }
</script>

<Board name="{slug}/attention" title="Review" lead="Work that stopped because it needs a person. Pick one to see why." count={queue.current?.data ? `${rows.length} ${status === 'RESOLVED' ? 'decided' : 'waiting'}` : null} loading={queue.current?.loading ?? null} {filtering} {selected} onback={back}>
  {#snippet filters()}
    <input type="search" aria-label="Search by name or number" placeholder="Name or number" value={q} oninput={(e) => router.setParams({ q: e.currentTarget.value })} />
    <select aria-label="Show" value={status} onchange={(e) => router.setParams({ status: e.currentTarget.value === 'RESOLVED' ? 'RESOLVED' : '' })}>
      <option value="OPEN">Waiting for you</option><option value="RESOLVED">Already decided</option>
    </select>
    <select aria-label="Reason" value={reason} onchange={(e) => router.setParams({ reason: e.currentTarget.value })}>
      <option value="">All reasons</option>{#each REASONS as r (r)}<option value={r}>{label(r)}</option>{/each}
    </select>
    <button class="flat" disabled={!filtering} onclick={clear}>Clear</button>
  {/snippet}
  {#snippet notice()}{#each waiting as p (p.idempotencyKey)}<PendingBanner pending={p} />{/each}{/snippet}

  {#snippet list()}
    <QueryView query={queue.current} what="the list">
      {#snippet skeleton()}<Skeleton shape="rows" />{/snippet}
      {#snippet children(all)}
        {#if !rows.length}
          <div class="cards">
            {#if all.length || filtering}
              <div class="empty spread">{all.length ? 'Nothing matches your search.' : 'You have not decided anything yet.'}<button onclick={clear}>Show everything that waits</button></div>
            {:else}
              <div class="empty stack clear">
                <h2>Nothing is waiting for you</h2>
                <p class="dim">New items appear here by themselves. You do not need to reload the page.</p>
                <div class="row">
                  {#if project.current?.data?.stats.draft_specs}<a class="button primary" href={href(slug, 'specs')}>Read the draft spec</a>
                  {:else if project.current?.data?.stats.by_state.READY}<a class="button primary" href={href(slug, 'tasks', [], { state: 'READY' })}>See tasks ready to start</a>{/if}
                  <a class="button" href={href(slug, 'ledger')}>See finished work</a>
                </div>
              </div>
            {/if}
          </div>
        {:else if status === 'RESOLVED'}
          <div class="cards resolved">
            {#each rows as r (r.attention_key)}
              <Disclosure>
                {#snippet title()}<span class="closed">{r.task_title}<Stamp code={r.decision ?? ''} text={r.decision ? DECIDED[r.decision] : undefined} /></span>{/snippet}
                <div class="well stack">
                  <Facts rows={[
                    { name: 'Task', text: r.task_title, key: r.task_key },
                    { name: 'Why it stopped', text: reasonList(r.reasons) },
                    { name: 'Decision', text: r.decision ? DECIDED[r.decision] : '' },
                    ...(r.comment ? [{ name: 'Comment', text: `“${r.comment}”` }] : []),
                    ...(r.resolved_by && r.resolved_src ? [{ name: 'Decided by', text: who(r.resolved_by, r.resolved_src) }] : []),
                    ...(r.resolved_at ? [{ name: 'Time', text: dateTime(r.resolved_at) }] : []),
                  ]} />
                  {#if r.gates}<strong>Checks</strong><GateStrip gates={r.gates} />{/if}
                  <a class="link" href={href(slug, 'tasks', [r.task_key])}>See the task</a>
                </div>
              </Disclosure>
            {/each}
          </div>
        {:else}
          <ul class="cards grid">
            {#each rows as r (r.attention_key)}
              <li out:slide={{ duration: filtering ? 0 : ms('base') }}>
                <Row
                  id={r.attention_key} taskKey={r.task_key} title={r.task_title} code={r.reasons[0]?.code ?? ''} badge={badgeOf(r)} gates={r.gates}
                  href={href(slug, 'attention', [r.attention_key], params)} selected={r.attention_key === selected}
                  onintent={() => queries.prefetch(attentionDetailQuery(slug, r))}
                />
              </li>
            {/each}
          </ul>
        {/if}
      {/snippet}
    </QueryView>
  {/snippet}

  {#snippet detail(key)}
    {const item = $derived(opened.current?.data)}
    {const head = $derived(item ?? row)}
    {#if head}
      <Ticket
        taskKey={head.task_key} pin={item && titles.current.get(item.task.spec_key) ? `${titles.current.get(item.task.spec_key)}”, version ${item.task.rev}` : ''} title={head.task_title}
        code={head.status === 'RESOLVED' ? (head.decision ?? '') : (head.reasons[0]?.code ?? '')} badge={head.status === 'RESOLVED' ? (head.decision ? DECIDED[head.decision] : undefined) : badgeOf(head)}
        reasons={head.status === 'OPEN' ? head.reasons : []} gates={head.gates} {proof} {dock}
        next={item && item.status === 'OPEN' && fileDiffers(item.file, item.task.artifact_hash) ? 'Ask for changes, so the agent hands in the file again.' : undefined}
      />
    {:else}
      <QueryView query={opened.current} what="this item">
        {#snippet skeleton()}<div class="panel"><Skeleton shape="lines" count={3} /><Skeleton shape="detail" /></div>{/snippet}
        {#snippet children(_data)}{/snippet}
      </QueryView>
    {/if}
  {/snippet}
</Board>

{#snippet proof()}
  <QueryView query={opened.current} what="the details">
    {#snippet skeleton()}<Skeleton shape="detail" />{/snippet}
    {#snippet children(item)}<Proof {slug} task={item.task} file={item.file} moved={item.moved} onreload={() => opened.current?.refresh()} attestations={item.attestations} review={item.status === 'OPEN'} bind:shown={() => shown, show} bind:page={() => page, turn} />{/snippet}
  </QueryView>
{/snippet}
{#snippet dock()}
  {const item = $derived(opened.current?.data)}
  {const moved = $derived(item !== undefined && (item.moved || changedCopies.has(slug, item.file)))}
  {const ready = $derived(item !== undefined && !moved && connection.canWrite)}
  {const differs = $derived(item !== undefined && item.status === 'OPEN' && fileDiffers(item.file, item.task.artifact_hash))}
  {const canAnswer = $derived((item ?? row)?.reasons[0]?.code === 'AMBIGUITY_FLAGGED' && item?.task.claimed_by !== null)}
  {#if (item ?? row)?.status === 'OPEN'}<Why float />{/if}
  {#if moved && item?.status === 'OPEN'}<p class="stop-line"><strong class="bad">You cannot decide yet.</strong> The file changed while it was loading.</p>
  {:else if differs}<p class="stop-line"><strong class="bad">You cannot approve this.</strong> The file shown is not the one that was handed in.</p>
  {:else if item?.status === 'OPEN' && !item.reasons.some((r) => r.code === 'SPEC_DRIFT')}{@render beside(() => {}, false)}{/if}
  {#if (item ?? row)?.status === 'RESOLVED'}
    <a class="button" href={href(slug, 'tasks', [item?.task_key ?? ''])}>See the task</a>
  {:else if (item ?? row)?.reasons.some((r) => r.code === 'SPEC_DRIFT')}
    <button class="danger" disabled={!ready} onclick={() => (review = { start: 'CANCEL' })}>Stop this task</button>
    <button class="primary" disabled={!ready} onclick={() => (review = { start: 'REPIN_SPEC' })}>Update to latest spec</button>
  {:else if canAnswer}
    <button disabled={!ready} onclick={() => (review = {})}>Other choices</button>
    <button class="primary" disabled={!ready} onclick={() => (review = { start: 'REQUEST_REVISION' })}>Answer the question</button>
  {:else}
    <button class="primary" disabled={!ready} onclick={() => (review = {})}>Make a decision</button>
  {/if}
{/snippet}

{#snippet beside(leave: () => void, busy: boolean)}
  {const file = $derived(opened.current?.data?.file)}
  {#if file && file.text !== null}<FileNotice {slug} {file} {shown} {page} disabled={busy} onall={() => { show('all'); leave(); void showFile(); }} />{/if}
{/snippet}

{#if review && opened.current?.data}
  <ReviewDialog {slug} item={opened.current.data} start={review.start} {beside} onclose={() => (review = null)} ondone={decided} />
{/if}

<style>
  .stop-line { flex: 1 1 100%; }
  .clear { padding: var(--sp4); }
  .resolved { padding-inline: var(--sp4); }
  .closed { display: flex; align-items: center; justify-content: space-between; gap: var(--sp2); }
  li { border-bottom: 1px solid var(--line); }
  li:last-child { border-bottom: 0; }
  @media (min-width: 768px) and (max-width: 1023px) { .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: var(--sp4); } }
</style>
