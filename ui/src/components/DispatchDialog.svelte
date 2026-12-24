<script lang="ts">
  import { untrack } from 'svelte';
  import { client } from '../lib/client.ts';
  import type { DispatchReport } from '../lib/api.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { plural, withNames } from '../lib/copy.ts';
  import { settle } from '../lib/motion.ts';
  import { queries } from '../lib/query.svelte.ts';
  import { Submission } from '../lib/submission.svelte.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import type { TaskRow } from '../lib/types.ts';
  import ActionError from './ActionError.svelte';
  import Dialog from './Dialog.svelte';
  import Why from './Why.svelte';
  import Key from './Key.svelte';

  /** Two results, never one: what started, and what still waits. */
  let { slug, tasks, onclose, onreport }: { slug: string; tasks: TaskRow[]; onclose: () => void; onreport: (r: DispatchReport) => void } = $props();
  const list = untrack(() => tasks);
  const titles = new Map(list.map((t) => [t.task_key, t.title]));
  const names = useTitles(() => slug);
  const submission = new Submission();
  let report = $state.raw<DispatchReport | null>(null);

  async function confirm(): Promise<void> {
    const result = await submission.send((o) => client.api.dispatch(slug, { task_keys: list.map((t) => t.task_key) }, o));
    if (!result) return;
    report = result;
    onreport(result);
    queries.invalidate('tasks', 'project', 'events', ...result.dispatched);
  }
</script>

<Dialog title={report ? (report.dispatched.length ? 'Started' : 'Nothing started yet') : `Start ${plural(list.length, 'task')}?`} busy={submission.busy} {onclose}>
  {#if report}
    <div class="stack" in:settle role="status">
      <div class="well"><h3 class="ok">Started · {report.dispatched.length}</h3>
        <ul>{#each report.dispatched as key (key)}<li>{titles.get(key)}<br /><Key code={key} /></li>{:else}<li class="dim">None</li>{/each}</ul></div>
      <div class="well"><h3 class={report.blocked.length ? 'gold' : 'dim'}>Still waiting · {report.blocked.length}</h3>
        <ul>{#each report.blocked as b (b.task_key)}<li>{titles.get(b.task_key)}<br /><Key code={b.task_key} /><p class="dim" data-key>Why: {withNames(b.reason, names.current)}</p></li>{:else}<li class="dim">None</li>{/each}</ul></div>
      {#if report.blocked.length}<p class="dim">They stay ticked, so you can start them later.</p>{/if}
    </div>
  {:else}
    <p>Agents begin right away. A task that has to wait for another one does not start yet, and you will see which.</p>
    <ul class="well">{#each list as t (t.task_key)}<li>{t.title}<br /><Key code={t.task_key} /></li>{/each}</ul>
  {/if}
  <ActionError {submission} />
  {#snippet footer()}
    {#if report}<button class="primary" onclick={onclose}>Done</button>
    {:else}
      <Why float />
      <button disabled={submission.busy} onclick={onclose}>Not now</button>
      <button class="primary" disabled={submission.busy || !connection.canWrite} onclick={confirm}>{submission.busy ? 'Starting…' : `Start ${plural(list.length, 'task')}`}</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  ul { display: grid; gap: var(--sp2); }
  h3 { margin-bottom: var(--sp2); }
</style>
