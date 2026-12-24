<script lang="ts">
  import { slide } from 'svelte/transition';
  import { ApiError } from '../lib/api.ts';
  import { changedCopies } from '../lib/changed.ts';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { DECIDED, label } from '../lib/copy.ts';
  import { fileDiffers } from '../lib/domain.ts';
  import { ms } from '../lib/motion.ts';
  import { notice } from '../lib/notice.svelte.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { attentionDetailQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import Why from './Why.svelte';
  import { focusOn, noteKey, notes, pendingDecisions, toasts } from '../lib/ui.svelte.ts';
  import type { PendingDecision } from '../lib/ui.svelte.ts';

  /** A decision was sent and no answer came back. Reads the item to learn what really happened, and
   *  offers the same request again under the same key. It never resends by itself, and only while the review is still about the file
   *  that the person decided on. Otherwise the way goes back to the review. */
  let { pending }: { pending: PendingDecision } = $props();
  const item = useQuery(() => attentionDetailQuery(pending.slug, { attention_key: pending.attentionKey, task_key: pending.taskKey }));
  const saved = $derived(item.current?.data?.status === 'RESOLVED');
  /** Somebody else was faster, and decided something else. */
  const overtaken = $derived(saved && item.current?.data?.decision !== pending.body.decision);
  const name = $derived(pending.body.override ? 'Approve anyway' : label(pending.body.decision));
  let sending = $state(false);
  const review = $derived(item.current?.data);
  /** The server knew it before this page did. */
  let refused = $state<'changed' | 'broken' | null>(null);
  /** Why this decision can never be sent again. Asking for changes is the way out of a broken copy,
   *  so that one still can. */
  const blocked = $derived(
    refused ?? (!review || saved ? null
      : review.moved || review.task.artifact_hash !== pending.artifactHash ? 'changed'
        : pending.body.decision === 'APPROVE' && fileDiffers(review.file, pending.artifactHash) ? 'broken' : null),
  );
  const unread = $derived(item.current?.error != null && item.current.error.code !== 'NETWORK');
  const ready = $derived(item.current?.healthy === true && blocked === null && !changedCopies.has(pending.slug, review?.file) && connection.canWrite);

  // This banner says itself what does and does not work, so the message over the page would only
  // cover it, or say the opposite. The word in the top bar stays.
  $effect(() => notice.speakInstead());

  function checkAgain(): void {
    // What failed is read again, and this review in any case.
    connection.refresh();
    if (!item.current?.error) void item.current?.refresh();
  }
  function reviewAgain(): void {
    const at = noteKey(pending.slug, pending.attentionKey);
    const text = [...new Set([notes.get(at), pending.body.comment].filter(Boolean))].join('\n');
    if (text) notes.set(at, text);
    pendingDecisions.remove(pending);
    router.go(href(pending.slug, 'attention', [pending.attentionKey]));
    void focusOn('.ticket h2');
  }

  async function resend(): Promise<void> {
    sending = true;
    try {
      // The file may have changed without a word. An event can cut the first look short.
      await item.current?.refresh();
      if (item.current && !item.current.healthy && !item.current.error) await item.current.refresh();
      if (!ready || saved) return;
      const done = await client.api.resolveAttention(pending.slug, pending.attentionKey, pending.body, { idempotencyKey: pending.idempotencyKey });
      pendingDecisions.remove(pending);
      toasts.show(`“${pending.title}” is now: ${label(done.task_state)}.`);
      queries.invalidate('attention', 'tasks', 'project', 'grants', pending.attentionKey, pending.taskKey);
    } catch (e) {
      const { code, details } = e instanceof ApiError ? e : { code: null, details: {} as Record<string, unknown> };
      if (code === 'ARTIFACT_HASH_MISMATCH') refused = details['field'] === 'stored_copy' ? 'broken' : 'changed';
      else toasts.show(e instanceof ApiError ? e.message : 'Sending failed.', 'bad');
      queries.invalidate(pending.attentionKey);
    } finally {
      sending = false;
    }
  }
</script>

<section class={['pending', { saved: saved && !overtaken }]} aria-label="Pending decision" transition:slide={{ duration: ms('base') }}>
  {#if overtaken}
    <p role="alert"><strong class="gold">Somebody decided this before you.</strong> “{DECIDED[item.current?.data?.decision ?? pending.body.decision]}” is saved for “{pending.title}”. Your decision “{name}” was not used.{#if item.current?.data?.comment}<span class="comment">Their comment: “{item.current.data.comment}”</span>{/if}{#if pending.body.comment}<span class="comment">Your comment was: “{pending.body.comment}”</span>{/if}</p>
    <div class="row"><button onclick={() => pendingDecisions.remove(pending)}>OK</button></div>
  {:else if saved}
    <p><strong class="ok">Decision confirmed.</strong> “{DECIDED[item.current?.data?.decision ?? pending.body.decision]}” is saved for “{pending.title}”.</p>
    <div class="row"><button onclick={() => pendingDecisions.remove(pending)}>OK</button></div>
  {:else if blocked}
    <p role="alert">
      {#if blocked === 'changed'}<strong class="bad">The file changed after you decided.</strong> You chose “{name}” for “{pending.title}”, but that was about the file before it. So your decision cannot be sent again. Look at the new file, then decide again.
      {:else}<strong class="bad">Your decision cannot be sent again.</strong> You chose “{name}” for “{pending.title}”. Somebody or something changed the stored copy. Do not approve it. Ask for changes, so the agent hands it in again.{/if}
      {pending.body.comment ? 'Your comment is kept for you.' : ''}
    </p>
    <div class="row"><button class="primary" onclick={reviewAgain}>Review it again</button></div>
  {:else}
    <p><strong class="gold">We don’t know yet if your decision was saved.</strong> You chose “{name}” for “{pending.title}”, but the connection dropped. {#if unread}The review could not be read again, so nothing can be sent now. Try “Check again”.{:else}{review && !item.current?.stale ? 'It still shows as waiting. ' : ''}Sending it again is safe: it counts only once.{/if}</p>
    <div class="send"><Why /><div class="row">
      <button onclick={checkAgain} disabled={item.current?.fetching}>{item.current?.fetching ? 'Checking…' : 'Check again'}</button>
      <button class="primary" onclick={resend} disabled={sending || !ready}>{sending ? 'Sending…' : 'Send again'}</button>
    </div></div>
  {/if}
</section>

<style>
  .pending { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2) var(--sp4); padding: var(--sp3) var(--sp4); border: 1px solid var(--rim); border-radius: 12px; background: var(--wash); }
  .saved { border-color: rgba(76, 184, 130, .35); background: rgba(76, 184, 130, .07); }
  .pending > p { flex: 1 1 240px; }
  .comment { display: block; }
</style>
