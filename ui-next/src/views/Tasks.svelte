<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import Board from '../components/Board.svelte';
  import ActionBar from '../components/ActionBar.svelte';
  import CancelDialog from '../components/CancelDialog.svelte';
  import DispatchDialog from '../components/DispatchDialog.svelte';
  import Proof from '../components/Proof.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Row from '../components/Row.svelte';
  import Why from '../components/Why.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Ticket from '../components/Ticket.svelte';
  import { connection } from '../lib/connection.svelte.ts';
  import { label, plural } from '../lib/copy.ts';
  import { IN_FLIGHT, isTerminal, matches } from '../lib/domain.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { taskDetailQuery, tasksQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import type { Risk, TaskRow, TaskState } from '../lib/types.ts';
  import { desktop, keepFirst } from '../lib/ui.svelte.ts';

  let { slug }: { slug: string } = $props();

  const params = $derived(router.route.params);
  const q = $derived(params['q'] ?? '');
  const stateFilter = $derived(params['state'] ?? '');
  const risk = $derived(params['risk'] ?? '');
  const spec = $derived(params['spec'] ?? '');
  const filtering = $derived(Boolean(q.trim() || stateFilter || risk || spec));

  const tasks = useQuery(() => tasksQuery(slug));
  const all = $derived(tasks.current?.data ?? []);
  const inState = (t: TaskRow): boolean => !stateFilter || (stateFilter === 'ACTIVE' ? IN_FLIGHT.includes(t.state) : t.state === stateFilter);
  const rows = $derived(all.filter((t) => inState(t) && (!risk || t.risk === risk) && (!spec || t.spec_key === spec) && matches(q, t.task_key, t.title, label(t.state))));
  const specKeys = $derived([...new Set(all.map((t) => t.spec_key))].sort());

  const titles = useTitles(() => slug);
  const autoOpen = keepFirst();
  const selected = $derived(router.route.path[0] ?? (desktop.current ? autoOpen(rows.map((t) => t.task_key)) : null));
  const row = $derived(all.find((t) => t.task_key === selected));
  const opened = useQuery(() => (selected ? taskDetailQuery(slug, selected) : null));
  const back = (): void => router.back(href(slug, 'tasks', [], params));

  const STATES: TaskState[] = ['NEEDS_ATTENTION', 'READY', 'DISPATCHED', 'IN_PROGRESS', 'SUBMITTED', 'EVALUATING', 'DRAFT', 'DELIVERED', 'REJECTED', 'CANCELED'];
  const RISKS: Risk[] = ['low', 'medium', 'high'];
  const clear = (): void => router.setParams({ q: '', state: '', risk: '', spec: '' });

  /** Selection survives filtering and opening a task. Rows that stop being ready drop out. */
  const picked = new SvelteSet<string>();
  const batch = $derived(all.filter((t) => t.state === 'READY' && picked.has(t.task_key)));
  const toggle = (key: string): void => void (picked.delete(key) || picked.add(key));

  let dialog = $state<'dispatch' | 'cancel' | null>(null);
</script>

<Board name="{slug}/tasks" title="Tasks" lead="Every piece of work, and how far it is. Tick the ones that are ready to start them." term="task" count={tasks.current?.data ? (filtering ? `${rows.length} of ${all.length}` : plural(rows.length, 'task')) : null} loading={tasks.current?.loading ?? null} {filtering} {selected} onback={back}>
  {#snippet filters()}
    <input type="search" aria-label="Search by name or number" placeholder="Name or number" value={q} oninput={(e) => router.setParams({ q: e.currentTarget.value })} />
    <select aria-label="Status" value={stateFilter} onchange={(e) => router.setParams({ state: e.currentTarget.value })}>
      <option value="">Any status</option><option value="ACTIVE">All in progress</option>
      {#each STATES as s (s)}<option value={s}>{label(s)}</option>{/each}
    </select>
    <select aria-label="Risk" value={risk} onchange={(e) => router.setParams({ risk: e.currentTarget.value })}>
      <option value="">Any risk</option>{#each RISKS as r (r)}<option value={r}>{label(r)} risk</option>{/each}
    </select>
    <select aria-label="Spec" value={spec} onchange={(e) => router.setParams({ spec: e.currentTarget.value })}>
      <option value="">Any spec</option>{#each specKeys as s (s)}<option value={s}>{titles.current.get(s) ?? s}</option>{/each}
    </select>
    <button class="flat" disabled={!filtering} onclick={clear}>Clear</button>
  {/snippet}
  {#snippet actions()}
    {#if batch.length}
      <ActionBar label="Selected tasks">
        <Why float />
        <p role="status">{batch.length} selected</p>
        <button onclick={() => picked.clear()}>Clear</button>
        <button class="primary" disabled={!connection.canWrite} onclick={() => (dialog = 'dispatch')}>Start {plural(batch.length, 'task')}</button>
      </ActionBar>
    {/if}
  {/snippet}

  {#snippet list()}
    <QueryView query={tasks.current} what="tasks">
      {#snippet skeleton()}<Skeleton shape="rows" count={8} />{/snippet}
      {#snippet children(_data)}
        {#if rows.length}
          <ul class="cards grid">
            {#each rows as t (t.task_key)}
              <li class={{ pickable: t.state === 'READY' }}>
                {#if t.state === 'READY'}
                  <label class="pick"><input type="checkbox" aria-label="Select {t.title}, task number {t.task_key}" checked={picked.has(t.task_key)} onchange={() => toggle(t.task_key)} /></label>
                {/if}
                <Row
                  id={t.task_key} taskKey={t.task_key} title={t.title} code={t.state} gates={t.gates}
                  href={href(slug, 'tasks', [t.task_key], params)} selected={t.task_key === selected}
                  onintent={() => queries.prefetch(taskDetailQuery(slug, t.task_key))}
                />
              </li>
            {/each}
          </ul>
        {:else if all.length}
          <div class="cards"><div class="empty spread">Nothing matches your search.<button onclick={clear}>Show all tasks</button></div></div>
        {:else}
          <div class="cards"><div class="empty stack"><h2>No tasks yet</h2><p class="dim">Agents plan tasks from an approved spec. Start by reading and approving a spec.</p><div><a class="button primary" href={href(slug, 'specs')}>Go to Specs</a></div></div></div>
        {/if}
      {/snippet}
    </QueryView>
  {/snippet}

  {#snippet detail(key)}
    {const head = $derived(opened.current?.data?.task ?? row)}
    {#if head}
      <Ticket
        taskKey={head.task_key} pin={titles.current.get(head.spec_key) ? `${titles.current.get(head.spec_key)}”, version ${head.rev}` : ''} title={head.title} code={head.state}
        reasons={opened.current?.data?.task.attention?.reasons ?? []} gates={head.gates} {proof}
        dock={isTerminal(head.state) && head.state !== 'DELIVERED' ? undefined : dock}
      />
    {:else}
      <QueryView query={opened.current} what="this task">
        {#snippet skeleton()}<div class="panel"><Skeleton shape="lines" count={3} /><Skeleton shape="detail" /></div>{/snippet}
        {#snippet children(_data)}{/snippet}
      </QueryView>
    {/if}
  {/snippet}
</Board>

{#snippet proof()}
  <QueryView query={opened.current} what="the details">
    {#snippet skeleton()}<Skeleton shape="detail" />{/snippet}
    {#snippet children({ task, attestations, file, moved })}
      <Proof {slug} {task} {file} {moved} onreload={() => opened.current?.refresh()} attestations={attestations.slice().reverse()} />
    {/snippet}
  </QueryView>
{/snippet}
{#snippet dock()}
  {const task = $derived(opened.current?.data?.task)}
  {#if row && !isTerminal(row.state)}<Why float />{/if}
  {#if task?.grant}<a class="button" href={href(slug, 'ledger', ['grants'], { task: task.task_key })}>See the receipt</a>{/if}
  {#if row && !isTerminal(row.state)}<button class="danger" disabled={!connection.canWrite} onclick={() => (dialog = 'cancel')}>Stop this task</button>{/if}
  {#if task?.attention}<a class="button primary" href={href(slug, 'attention', [task.attention.attention_key])}>Go to the decision</a>{/if}
{/snippet}

{#if dialog === 'dispatch'}
  <DispatchDialog {slug} tasks={batch} onclose={() => (dialog = null)} onreport={(r) => r.dispatched.forEach((k) => picked.delete(k))} />
{:else if dialog === 'cancel' && row}
  <CancelDialog {slug} task={row} onclose={() => (dialog = null)} />
{/if}

<style>
  li { border-bottom: 1px solid var(--line); }
  li:last-child { border-bottom: 0; }
  .pickable { display: grid; grid-template-columns: 48px minmax(0, 1fr); }
  .pick { justify-content: center; padding-left: var(--sp1); }
  @media (min-width: 768px) and (max-width: 1023px) { .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: var(--sp4); } }
</style>
