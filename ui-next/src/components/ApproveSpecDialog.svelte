<script lang="ts">
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { settle } from '../lib/motion.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { impactQuery, tasksQuery } from '../lib/resources.ts';
  import { Submission } from '../lib/submission.svelte.ts';
  import type { SpecDetail } from '../lib/types.ts';
  import ActionError from './ActionError.svelte';
  import Dialog from './Dialog.svelte';
  import Key from './Key.svelte';
  import QueryView from './QueryView.svelte';
  import Why from './Why.svelte';
  import Skeleton from './Skeleton.svelte';

  let { slug, spec, onclose }: { slug: string; spec: SpecDetail; onclose: () => void } = $props();
  const tasks = useQuery(() => tasksQuery(slug));
  /** Asked again until the version is approved. After that, the answer of the approval counts. */
  const impact = useQuery(() => (paused ? null : impactQuery(slug, spec.spec_key, spec.rev)));
  const submission = new Submission();
  const titles = $derived(new Map((tasks.current?.data ?? []).map((t) => [t.task_key, t.title])));
  let note = $state('');
  let paused = $state.raw<string[] | null>(null);

  async function confirm(): Promise<void> {
    const done = await submission.send((o) => client.api.approveSpec(slug, spec.spec_key, spec.rev, { confirm: true, ...(note.trim() ? { note: note.trim() } : {}) }, o));
    if (!done) return;
    paused = done.drifted_tasks;
    queries.invalidate('specs', 'tasks', 'attention', 'project', 'events');
  }
</script>

<Dialog title={paused ? `Version ${spec.rev} is approved` : `Approve version ${spec.rev}?`} eyebrow={spec.title} busy={submission.busy} dirty={note.trim() !== ''} {onclose}>
  {#if paused}
    <div class="stack" in:settle role="status">
      <p class="ok">From now on, agents follow version {spec.rev}.</p>
      <p>{paused.length ? 'These tasks paused, because a rule they follow changed. You find them under Review:' : 'No open task has to change.'}</p>
      {#if paused.length}<ul class="well">{#each paused as key (key)}<li>{titles.get(key) ?? key}<br /><Key code={key} /></li>{/each}</ul>{/if}
    </div>
  {:else}
    <p>Agents then follow this version and no longer the old one. You cannot undo this, but you can approve a newer version later.</p>
    <QueryView query={impact.current} what="affected tasks" inline>
      {#snippet skeleton()}<Skeleton shape="lines" count={4} />{/snippet}
      {#snippet children({ affected_tasks })}
        {#if affected_tasks.length}
          <p>{affected_tasks.length} open {affected_tasks.length === 1 ? 'task pauses and comes to you, because a rule it follows' : 'tasks pause and come to you, because a rule they follow'} has changed:</p>
          <ul class="well">{#each affected_tasks as t (t.task_key)}<li>{t.title}</li>{/each}</ul>
        {:else}<p>No open task has to change, so nothing pauses.</p>{/if}
      {/snippet}
    </QueryView>
    <div class="field"><label for="note">Note<span class="dim">Optional</span></label><textarea id="note" bind:value={note} maxlength="2000" placeholder="For example: agreed in the Monday meeting."></textarea></div>
  {/if}
  <ActionError {submission} />
  {#snippet footer()}
    {#if paused}<button class="primary" onclick={onclose}>Done</button>
    {:else}
      <Why float />
      <button disabled={submission.busy} onclick={onclose}>Not now</button>
      <button class="primary" disabled={submission.busy || !connection.canWrite} onclick={confirm}>{submission.busy ? 'Approving…' : 'Approve this version'}</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  ul { display: grid; gap: var(--sp2); }
  .field { display: grid; gap: var(--sp1); }
  label { min-height: 0; justify-content: space-between; }
</style>
