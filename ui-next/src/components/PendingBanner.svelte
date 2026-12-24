<script lang="ts">
  import { slide } from 'svelte/transition';
  import { ApiError } from '../lib/api.ts';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { DECIDED, label } from '../lib/copy.ts';
  import { ms } from '../lib/motion.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { attentionDetailQuery } from '../lib/resources.ts';
  import Why from './Why.svelte';
  import { pendingDecisions, toasts } from '../lib/ui.svelte.ts';
  import type { PendingDecision } from '../lib/ui.svelte.ts';

  /** A decision was sent and no answer came back. Reads the item to learn what really happened, and
   *  offers the same request again under the same key. It never resends by itself. */
  let { pending }: { pending: PendingDecision } = $props();
  const item = useQuery(() => attentionDetailQuery(pending.slug, { attention_key: pending.attentionKey, task_key: pending.taskKey }));
  const saved = $derived(item.current?.data?.status === 'RESOLVED');
  const name = $derived(pending.body.override ? 'Approve anyway' : label(pending.body.decision));
  let sending = $state(false);

  async function resend(): Promise<void> {
    sending = true;
    try {
      const done = await client.api.resolveAttention(pending.slug, pending.attentionKey, pending.body, { idempotencyKey: pending.idempotencyKey });
      pendingDecisions.remove(pending);
      toasts.show(`“${pending.title}” is now: ${label(done.task.state)}.`);
      queries.invalidate('attention', 'tasks', 'project', 'grants', pending.attentionKey, pending.taskKey);
    } catch (e) {
      toasts.show(e instanceof ApiError ? e.message : 'Sending failed.', 'bad');
      queries.invalidate(pending.attentionKey);
    } finally {
      sending = false;
    }
  }
</script>

<section class={['pending', { saved }]} aria-label="Pending decision" transition:slide={{ duration: ms('base') }}>
  {#if saved}
    <p><strong class="ok">Decision confirmed.</strong> “{DECIDED[item.current?.data?.decision ?? pending.body.decision]}” is saved for “{pending.title}”.</p>
    <div class="row"><button onclick={() => pendingDecisions.remove(pending)}>OK</button></div>
  {:else}
    <p><strong class="gold">We don’t know yet if your decision was saved.</strong> You chose “{name}” for “{pending.title}”, but the connection dropped. {item.current?.data && !item.current.stale ? 'It still shows as waiting. ' : ''}Sending it again is safe: it counts only once.</p>
    <div class="send"><Why /><div class="row">
      <button onclick={() => item.current?.refresh()} disabled={item.current?.fetching}>{item.current?.fetching ? 'Checking…' : 'Check again'}</button>
      <button class="primary" onclick={resend} disabled={sending || !connection.canWrite}>{sending ? 'Sending…' : 'Send again'}</button>
    </div></div>
  {/if}
</section>

<style>
  .pending { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2) var(--sp4); padding: var(--sp3) var(--sp4); border: 1px solid var(--rim); border-radius: 12px; background: var(--wash); }
  .saved { border-color: rgba(76, 184, 130, .35); background: rgba(76, 184, 130, .07); }
  .pending > p { flex: 1 1 240px; }
</style>
