<script lang="ts">
  import { KIND_LABEL, VOID_LABEL, label } from '../lib/copy.ts';
  import { criterionText } from '../lib/domain.ts';
  import type { Shown } from '../lib/preview.ts';
  import { reasonList } from '../lib/facts.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import { focusOn } from '../lib/ui.svelte.ts';
  import type { Attestation, SubmittedFile as File, TaskBundle } from '../lib/types.ts';
  import Disclosure from './Disclosure.svelte';
  import Facts from './Facts.svelte';
  import Info from './Info.svelte';
  import Key from './Key.svelte';
  import Stamp from './Stamp.svelte';
  import SubmittedFile from './SubmittedFile.svelte';

  let { slug, task, file, moved, onreload, attestations, review = false, shown = $bindable('start'), page = $bindable(0) }: { slug: string; task: TaskBundle; file: File | null; /** The file changed while it was read, so it is not here. */ moved: boolean; onreload: () => void; attestations: Attestation[]; /** Somebody has to decide about the file, so it is open. */ review?: boolean; /** How much of the text of the file is asked for. */ shown?: Shown; /** Which page of it is on the screen. */ page?: number } = $props();
  const titles = useTitles(() => slug);
  const first = $derived(task.depends_on.map((key) => titles.current.get(key)));
  const active = $derived(attestations.filter((a) => !a.voided_at));
  const voided = $derived(attestations.filter((a) => a.voided_at));
  /** Newest first: the last check of an older version of the file. */
  const old = $derived(voided.filter((a) => a.void_reason === 'ARTIFACT_HASH_CHANGED'));
  let earlier = $state(false);
  function showEarlier(): void {
    earlier = true;
    void focusOn('.earlier summary').then(() => [...document.querySelectorAll('.earlier')].find((e) => !e.closest('[inert]'))?.scrollIntoView({ block: 'start' }));
  }
  const overridden = $derived(task.grant?.override_reasons_json ?? null);
  /** A result names its check by key; people want to read what was checked. */
  const nameOf = (a: Attestation): string => task.criteria.find((c) => c.ac_key === a.ac_key)?.description ?? a.ac_key;
</script>

{#snippet checks(rows: Attestation[])}
  {#each rows as a (a.att_key)}
    <div class="check">
      <div class="result"><strong>{nameOf(a)}</strong><Stamp code={a.voided_at ? 'NONE' : a.status} text="{label(a.status)}{a.score === null ? '' : `, score ${a.score.toFixed(2)} of 1`}" /></div>
      {#if a.summary}<p>{a.summary}</p>{/if}
      {#if a.void_reason}<p class="dim">{VOID_LABEL[a.void_reason]}.</p>{/if}
      <Key code={a.att_key} />
    </div>
  {/each}
{/snippet}

<div class="proof well">
  <Disclosure title="The submitted file" open={review}>
    {#if file && task.artifact_uri && task.artifact_hash}
      <SubmittedFile {slug} {file} {onreload} bind:shown bind:page uri={task.artifact_uri} hash={task.artifact_hash} use={review ? 'review' : 'task'} changed={old[0] && { since: old[0].created_at, results: old.length, show: showEarlier }} />
    {:else if moved}
      <p><strong class="gold">The file changed while it was loading.</strong> Load it again to see the newest version.</p>
      <div><button type="button" onclick={onreload}>Load it again</button></div>
    {:else}<p class="dim">The agent has not handed in a file yet.</p>{/if}
  </Disclosure>
  <Disclosure title="Check results ({active.length})">
    <p class="dim">Results for the current file.<Info id="attestation" /></p>
    {@render checks(active)}
    {#if !active.length}<p>No check has reported yet.</p>{/if}
  </Disclosure>
  {#if voided.length}
    <div class="earlier"><Disclosure title="Earlier results ({voided.length})" bind:open={earlier}><p class="dim">Kept for the record. They do not count any more.</p>{@render checks(voided)}</Disclosure></div>
  {/if}
  <Disclosure title="What was asked">
    {#if task.description}<p>{task.description}</p>{/if}
    <Facts rows={[
      { name: 'Spec', text: `${titles.current.get(task.spec_key) ?? 'Loading'}, version ${task.rev}`, key: task.spec_key, term: 'spec' },
      { name: 'Risk', text: label(task.risk), term: 'risk' },
      { name: 'Can start', text: task.depends_on.length ? `After ${first.map((t) => `“${t ?? 'another task'}”`).join(' and ')} is finished` : 'At any time. It waits for no other task' },
    ]} />
    <p><strong>Checks it has to pass</strong></p>
    <ul>{#each task.criteria as c (c.ac_key)}<li><strong>{KIND_LABEL[c.kind]}</strong><span>{criterionText(c)}</span></li>{/each}</ul>
  </Disclosure>
  {#if overridden}
    <Disclosure title="Approved anyway">
      <p>A person finished this task although these points were open: {reasonList(overridden)}. The receipt keeps that.<Info id="override" /></p>
    </Disclosure>
  {/if}
</div>

<style>
  .proof { padding-block: 0; }
  .earlier { border-block: 1px solid var(--line); }
  .proof :global(summary) { color: var(--bone); }
  .check { display: grid; gap: var(--sp1); }
  .check + .check { border-top: 1px solid var(--line); padding-top: var(--sp3); }
  .result { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sp2); }
  .result strong { font-weight: 500; }
  .result :global(.stamp) { flex: none; }
  ul { display: grid; gap: var(--sp2); }
  li { display: grid; }
  li strong { font-weight: 500; color: var(--bone); }
</style>
