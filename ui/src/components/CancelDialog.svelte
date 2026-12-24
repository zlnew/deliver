<script lang="ts">
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { label } from '../lib/copy.ts';
  import { queries } from '../lib/query.svelte.ts';
  import { Submission } from '../lib/submission.svelte.ts';
  import type { TaskRow } from '../lib/types.ts';
  import { toasts } from '../lib/ui.svelte.ts';
  import ActionError from './ActionError.svelte';
  import Why from './Why.svelte';
  import Dialog from './Dialog.svelte';

  let { slug, task, onclose }: { slug: string; task: TaskRow; onclose: () => void } = $props();
  const submission = new Submission();
  let reason = $state('');
  let problem = $state('');

  async function confirm(): Promise<void> {
    problem = reason.trim() ? '' : 'Write a reason first, so others know why it stopped.';
    if (problem) return;
    const done = await submission.send((o) => client.api.cancelTask(slug, task.task_key, { reason: reason.trim(), confirm: true }, o));
    if (!done) return;
    toasts.show(`“${task.title}” is now: ${label(done.state)}.`);
    queries.invalidate('tasks', 'attention', 'project', 'events', task.task_key);
    onclose();
  }
</script>

<Dialog title="Stop this task?" eyebrow={task.title} busy={submission.busy} dirty={reason.trim() !== ''} {onclose}>
  <p>The agent stops working on this task, and it leaves your Review list. You cannot reopen it.</p>
  <div class="field">
    <label for="reason">Reason</label>
    <textarea id="reason" bind:value={reason} maxlength="2000" aria-required="true" aria-invalid={problem !== ''} placeholder="For example: we no longer sell vouchers."></textarea>
  </div>
  <ActionError {submission} {problem} />
  {#snippet footer()}
    <Why float />
    <button disabled={submission.busy} onclick={onclose}>Keep the task</button>
    <button class="primary stop" disabled={submission.busy || !connection.canWrite} onclick={confirm}>{submission.busy ? 'Stopping…' : 'Stop this task'}</button>
  {/snippet}
</Dialog>

<style>
  .field { display: grid; gap: var(--sp1); }
  label { min-height: 0; }
</style>
