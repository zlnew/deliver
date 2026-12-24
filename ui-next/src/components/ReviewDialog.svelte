<script lang="ts">
  import { untrack } from 'svelte';
  import type { Snippet } from 'svelte';
  import { client } from '../lib/client.ts';
  import type { ResolveBody } from '../lib/api.ts';
  import { changedCopies } from '../lib/changed.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { EXPLAIN, KIND_LABEL, fileName, label } from '../lib/copy.ts';
  import { criterionText, decisionOptions, fileDiffers } from '../lib/domain.ts';
  import type { DecisionOption } from '../lib/domain.ts';
  import { settle } from '../lib/motion.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { specDetailQuery, specsQuery } from '../lib/resources.ts';
  import type { ReviewItem } from '../lib/resources.ts';
  import { Submission } from '../lib/submission.svelte.ts';
  import type { Decision } from '../lib/types.ts';
  import { focusOn, noteKey, notes, pendingDecisions, toasts } from '../lib/ui.svelte.ts';
  import ActionError from './ActionError.svelte';
  import Dialog from './Dialog.svelte';
  import Facts from './Facts.svelte';
  import Icon from './Icon.svelte';
  import Info from './Info.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';
  import Why from './Why.svelte';
  import Stamp from './Stamp.svelte';

  /** Choose a decision, read what it will do, confirm. `start` skips the first step. */
  let { slug, item, start, beside, onclose, ondone }: { slug: string; item: ReviewItem; start?: Decision; /** What to know about the file, beside the button that approves it. Gets the way out of here, and whether that is closed while the decision is being saved. */ beside: Snippet<[leave: () => void, busy: boolean]>; onclose: () => void; ondone: () => void } = $props();

  // The dialog is about the item as it was when it opened. If it changes underneath, the effect
  // below closes the dialog instead of confirming something the person did not read. A file can
  // change without a change to the task: then `altered` stops the decision and says why.
  const opened = untrack(() => item);
  const task = opened.task;
  const drift = opened.reasons.some((r) => r.code === 'SPEC_DRIFT');
  const question = opened.reasons.some((r) => r.code === 'AMBIGUITY_FLAGGED');
  /** The server found that its copy is not the file that was handed in. */
  let broken = $state(false);
  /** The file of now against the file of when the dialog opened: its fingerprint, and what the server
   *  found in its copy. */
  const altered = $derived.by((): 'changed' | 'broken' | null => {
    if (item.task.artifact_hash !== task.artifact_hash) return 'changed';
    if (broken) return 'broken';
    // Known before the review could be read again.
    if (changedCopies.has(slug, item.file)) return 'changed';
    if ((item.file?.content_hash ?? null) === (opened.file?.content_hash ?? null)) return null;
    return fileDiffers(item.file, task.artifact_hash) ? 'broken' : 'changed';
  });
  const options = $derived(decisionOptions(opened.reasons.map((r) => r.code), task, altered !== null || fileDiffers(opened.file, task.artifact_hash)));
  const idOf = (o: DecisionOption): string => (o.override ? 'OVERRIDE' : o.decision);
  const titleOf = (o: DecisionOption): string => (o.override ? 'Approve anyway' : question && o.decision === 'REQUEST_REVISION' ? 'Answer and send back' : label(o.decision));

  const submission = new Submission();
  let step = $state<'choose' | 'confirm'>(untrack(() => start) ? 'confirm' : 'choose');
  // An override is never the starting choice. A person has to pick it.
  // The same for closing the task: those cannot be undone.
  let picked = $state(untrack(() => start ?? idOf(options.find((o) => !o.blockers.length && !o.override) ?? options[0]!)));
  const noteAt = untrack(() => noteKey(slug, opened.attention_key));
  let comment = $state(notes.get(noteAt) ?? '');
  notes.delete(noteAt);
  let problem = $state('');
  let chosen = $state<string[] | null>(null);
  const option = $derived(options.find((o) => idOf(o) === picked) ?? options[0]!);
  const repin = $derived(option.decision === 'REPIN_SPEC');
  const answering = $derived(question && option.decision === 'REQUEST_REVISION');
  const final = $derived(option.override || option.decision === 'REJECT' || option.decision === 'CANCEL');
  /** A changed file stops every decision. A broken copy stops only approving. */
  const stopped = $derived(altered === 'changed' || (altered === 'broken' && option.blockers.length > 0));
  const keepNote = (): void => {
    if (comment) notes.set(noteAt, comment);
  };
  let again = $state<HTMLButtonElement>();
  $effect(() => {
    // The button that was just taken away may have had the focus. The comment box keeps it.
    if (stopped && (!document.activeElement || document.activeElement === document.body || document.activeElement.matches(':disabled'))) again?.focus();
  });
  function close(): void {
    if (altered) keepNote();
    onclose();
  }
  function leave(): void {
    keepNote();
    onclose();
  }
  function goTo(next: 'choose' | 'confirm'): void {
    problem = '';
    step = next;
    void focusOn('dialog h2');
  }

  $effect(() => {
    const moved = item.moved || item.status !== opened.status || item.task.updated_at !== opened.task.updated_at;
    if (moved && !untrack(() => submission.busy)) {
      if (item.status === 'OPEN') untrack(keepNote);
      toasts.show(`“${opened.task_title}” changed while you were reviewing it. Check it again before you decide.`, 'bad');
      onclose();
    }
  });

  // Update to latest spec: the newest approved revision and its checks.
  const specs = useQuery(() => (drift ? specsQuery(slug) : null));
  const approvedRev = $derived(specs.current?.data?.find((s) => s.spec_key === task.spec_key)?.revisions.find((r) => r.status === 'APPROVED')?.rev ?? null);
  const specTitle = $derived(specs.current?.data?.find((s) => s.spec_key === task.spec_key)?.title);
  const target = useQuery(() => (approvedRev === null ? null : specDetailQuery(slug, task.spec_key, approvedRev)));
  const available = $derived(target.current?.data?.reqs.flatMap((r) => r.criteria) ?? []);
  const before = new Set(task.criteria.map((c) => c.lineage_id));
  const acKeys = $derived(chosen ?? available.filter((c) => before.has(c.lineage_id)).map((c) => c.ac_key));
  const toggle = (key: string): void => {
    chosen = acKeys.includes(key) ? acKeys.filter((k) => k !== key) : [...acKeys, key];
    problem = '';
  };

  const CONSEQUENCE: Record<Decision, string> = {
    APPROVE: 'The task is finished, and a receipt is made for this file.',
    REQUEST_REVISION: question ? 'The agent gets your answer and continues.' : 'The agent works on it again. The task comes back to you if it needs you.',
    REJECT: 'The work is not good enough, and the task closes. You cannot reopen it.',
    REPIN_SPEC: 'The agent starts again with the new rules. The current file and its check results are removed.',
    CANCEL: 'The work is no longer needed, and the task closes. You cannot reopen it.',
  };

  function askForChanges(): void {
    submission.error = null;
    picked = 'REQUEST_REVISION';
    goTo('confirm');
  }
  async function confirm(): Promise<void> {
    problem = '';
    if (stopped) return;
    if (option.override && !comment.trim()) {
      problem = 'Add a comment: say why you approve this anyway.';
      return;
    }
    if (answering && !comment.trim()) {
      problem = 'Write your answer first. The agent needs it to continue.';
      return;
    }
    if (repin && (approvedRev === null || !acKeys.length)) {
      problem = 'Tick at least one check.';
      return;
    }
    const body: ResolveBody = {
      decision: option.decision, confirm: true,
      ...(option.override ? { override: true } : {}),
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      ...(repin && approvedRev !== null ? { to_rev: approvedRev, ac_keys: acKeys } : {}),
    };
    const result = await submission.send((o) => client.api.resolveAttention(slug, opened.attention_key, body, o));
    if (result) {
      const { task_state, grant_key, grant_mode } = result;
      toasts.show(`“${opened.task_title}” is now: ${label(task_state)}.${grant_key && grant_mode ? ` ${label(grant_mode)}. Receipt number ${grant_key}.` : ''}`);
      queries.invalidate('attention', 'tasks', 'project', 'grants', 'events', opened.attention_key, opened.task_key);
      onclose();
      ondone();
    } else if (submission.error?.code === 'UNKNOWN_OUTCOME' && submission.key) {
      pendingDecisions.add({ slug, attentionKey: opened.attention_key, taskKey: opened.task_key, title: opened.task_title, artifactHash: task.artifact_hash, body, idempotencyKey: submission.key });
      queries.invalidate(opened.attention_key);
      onclose();
    } else if (submission.error?.details['field'] === 'stored_copy') {
      broken = true;
      submission.error = null;
      queries.invalidate(opened.attention_key);
    } else if (submission.error?.status === 409) {
      queries.invalidate('attention', opened.attention_key);
    }
  }
</script>

<Dialog
  title={step === 'choose' ? 'What should happen?' : answering ? 'Answer the question' : `${titleOf(option)}?`}
  eyebrow={opened.task_title}
  dirty={comment.trim() !== ''}
  busy={submission.busy}
  minHeight="min(480px, 90dvh)"
  onclose={close}
>
  {#key step}
    <div class="stack step" in:settle>
      {#if step === 'choose' || option.override || answering}
        <ul class="reasons">{#each opened.reasons as r (r.code)}<li><strong>{label(r.code)}</strong><span class="dim">{EXPLAIN[r.code]}</span><span>{r.detail}</span></li>{/each}</ul>
      {/if}

      {#if step === 'choose'}
        <fieldset>
          <legend class="sr">Decision</legend>
          {#each options as o (idOf(o))}
            <label class={{ blocked: o.blockers.length > 0 }}>
              <input type="radio" name="decision" value={idOf(o)} bind:group={picked} disabled={o.blockers.length > 0} />
              <span>
                <strong class={o.override || o.decision === 'REJECT' || o.decision === 'CANCEL' ? 'bad' : ''}>{titleOf(o)}</strong>
                <span class="dim">{o.blockers.length ? `Not possible now. ${o.blockers.join(' ')}` : o.override ? 'Finishes the task although the points above are open. You must say why.' : CONSEQUENCE[o.decision]}</span>
              </span>
            </label>
          {/each}
        </fieldset>
      {:else}
        <div class="well effect">
          <h3>What happens</h3>
          <div class="move"><Stamp code="NEEDS_ATTENTION" /><Icon name="next" /><span class="sr">becomes</span><Stamp code={option.result} /></div>
          <p>{CONSEQUENCE[option.decision]}</p>
          {#if option.decision === 'APPROVE'}
            <p>The receipt will say “{label(option.override ? 'HUMAN_OVERRIDE' : 'HUMAN_APPROVED')}”{option.override ? ' and keep the open points and your comment for good' : ''}.{#if option.override}<Info id="override" />{/if}</p>
            {#if task.artifact_hash}<Facts rows={[{ name: 'File', text: fileName(task.artifact_uri), marked: true }, { name: 'Fingerprint of the file', hash: task.artifact_hash, term: 'fingerprint' }]} />{/if}
          {/if}
        </div>
        {#if repin}
          <p><strong>{specTitle ? `“${specTitle}”: ` : ''}from version {task.rev} to version {approvedRev ?? '…'}</strong><Info id="repin" /></p>
          <p>These checks apply from now on. The ones it had before are already ticked.</p>
          {#if target.current}
            <QueryView query={target.current} what="the approved version" inline>
              {#snippet skeleton()}<Skeleton shape="lines" count={4} />{/snippet}
              {#snippet children(_data)}
                <fieldset>
                  <legend class="sr">Checks from the approved version</legend>
                  {#each available as c (c.ac_key)}
                    <label>
                      <input type="checkbox" checked={acKeys.includes(c.ac_key)} onchange={() => toggle(c.ac_key)} />
                      <span><strong>{KIND_LABEL[c.kind]}</strong><span class="dim">{criterionText(c)}</span></span>
                    </label>
                  {/each}
                </fieldset>
              {/snippet}
            </QueryView>
          {:else}
            <QueryView query={specs.current} what="the approved version">
              {#snippet skeleton()}<Skeleton shape="lines" count={4} />{/snippet}
              {#snippet children(_data)}<p class="bad">No version is approved at the moment. Approve one under Specs first.</p>{/snippet}
            </QueryView>
          {/if}
        {/if}
        <div class="field">
          <label for="comment">{answering ? 'Your answer' : option.override ? 'Comment: why do you approve this anyway?' : option.decision === 'REQUEST_REVISION' ? 'Comment: what should be different?' : 'Comment'}{#if !answering && !option.override}<span class="dim">Optional</span>{/if}</label>
          <textarea id="comment" bind:value={comment} maxlength="2000" aria-required={option.override || answering} aria-invalid={problem !== '' && !comment.trim()} placeholder={answering ? 'For example: use the shop’s local time.' : option.override ? 'For example: the two failing orders are test orders.' : ''}></textarea>
        </div>
      {/if}
    </div>
  {/key}
  {#if stopped}
    <p role="alert"><strong class="bad">{altered === 'changed' ? 'The file changed while you were deciding.' : 'You cannot approve this.'}</strong>
      {altered === 'changed' ? 'So this decision cannot be saved. Look at the new file, then decide again.' : 'Somebody or something changed the stored copy. Do not approve it. Ask for changes, so the agent hands it in again.'}
      {comment.trim() ? 'Your comment is kept for you.' : ''}</p>
  {:else}
    <ActionError {submission} {problem} />
  {/if}
  {#snippet footer()}
    {#if stopped}
      <button bind:this={again} class={{ primary: altered === 'changed' }} disabled={submission.busy} onclick={close}>Review it again</button>
      {#if altered === 'broken'}<button class="primary" disabled={!task.claimed_by} onclick={askForChanges}>{label('REQUEST_REVISION')}</button>{/if}
    {:else if step === 'choose'}
      <button class="primary" disabled={option.blockers.length > 0} onclick={() => goTo('confirm')}>Continue</button>
    {:else}
      <Why float />
      {#if option.decision === 'APPROVE'}{@render beside(leave, submission.busy)}{/if}
      <button disabled={submission.busy} onclick={() => (drift ? onclose() : goTo('choose'))}>{drift ? 'Not now' : 'Back'}</button>
      <button class={['primary', { stop: final }]} disabled={submission.busy || !connection.canWrite} onclick={confirm}>
        {submission.busy ? 'Saving…' : titleOf(option)}
      </button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .step { gap: var(--sp4); }
  .reasons { display: grid; gap: var(--sp3); }
  .reasons li { display: grid; padding-left: var(--sp3); border-left: 2px solid var(--rim); }
  .effect { display: grid; gap: var(--sp2); }
  .move { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp2); color: var(--dim); }
  .field { display: grid; gap: var(--sp1); }
  .field label { min-height: 0; padding: 0; justify-content: space-between; }
  fieldset { border: 1px solid var(--line); border-radius: 12px; margin: 0; padding: 0; overflow: clip; }
  fieldset label { padding: var(--sp3) var(--sp4); gap: var(--sp3); align-items: flex-start; transition: background-color var(--t-fast); }
  fieldset label + label { border-top: 1px solid var(--line); }
  label:has(input:checked) { background: var(--wash); box-shadow: inset 2px 0 var(--gold); }
  label:has(:focus-visible) { outline: 2px solid var(--gold); outline-offset: -2px; }
  fieldset label > span { display: grid; gap: 2px; }
  .blocked { cursor: not-allowed; }
  .blocked strong { color: var(--dim); }
</style>
