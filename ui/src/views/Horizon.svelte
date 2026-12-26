<script lang="ts">
  import { untrack } from 'svelte';
  import Answer from '../components/Answer.svelte';
  import Find from '../components/Find.svelte';
  import Landed from '../components/Landed.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Place from '../components/Place.svelte';
  import Rows from '../components/Rows.svelte';
  import Vista from '../components/Vista.svelte';
  import { useAct } from '../lib/act.svelte.ts';
  import { ApiError } from '../lib/api.ts';
  import { client } from '../lib/client.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { grantsQuery, tasksQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { StopReason } from '../lib/types.ts';
  import { finds, many, upper, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const grants = useQuery(() => grantsQuery(slug));
  const tasks = useQuery(() => tasksQuery(slug));
  const names = $derived(new Map(tasks.current?.data?.map((t) => [t.task_key, t.title])));
  const all = $derived(grants.current?.data?.toReversed() ?? []);
  const one = $derived(router.route.key);
  let find = $state('');
  const rows = $derived.by(() => {
    const has = finds(find);
    return one ? all.filter((g) => g.grant_key === one) : all.filter((g) => has(names.get(g.task_key) ?? '', g.task_key, g.grant_key, g.spec_key));
  });

  const act = useAct();
  let checked = $state<{ n: number; at: string } | null>(null);
  /** The first record that is not how it was written. */
  const cracked = $derived(typeof act.error?.details['grant_key'] === 'string' ? act.error.details['grant_key'] : null);
  async function verify(): Promise<void> {
    checked = null;
    await act.run((o) => client.api.verifyGrants(slug, o), ({ verified }) => {
      checked = { n: verified, at: new Date().toISOString() };
      return '';
    });
  }
  /** A record with its own address starts open. After that only a person opens and closes it. */
  const open = (e: HTMLDetailsElement): void => { e.open = untrack(() => one !== null); };
  let saving = $state(false);
  let problem = $state('');
  async function save(): Promise<void> {
    saving = true;
    problem = '';
    try {
      const url = URL.createObjectURL(new Blob([await client.api.exportMarkdown(slug)], { type: 'text/markdown' }));
      Object.assign(document.createElement('a'), { href: url, download: `novalit-${slug}.md` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      problem = e instanceof ApiError ? e.message : 'The browser could not save it.';
    }
    saving = false;
  }
  /** What a record says about a landing without proof. The old words are still in old records. */
  const WHY: Record<string, string> = { HUMAN_CRITERION: 'Your eyes were missing', MISSING_EVIDENCE: 'No signal', STALE_EVIDENCE: 'No signal from this launch', GATE_FAILED: 'Eclipsed', EVAL_BORDERLINE: 'The proof was not clear', SPEC_DRIFT: 'Its star had changed' };
  const why = (r: StopReason): string => WHY[r.code] ?? r.code.toLowerCase().replaceAll('_', ' ');
</script>

<Page title="Event horizon" lead="What crosses it never comes back, and nobody can change it. Each crossing holds on to the one before, so a lie leaves a crack.">
  {#snippet sky()}<Vista of="horizon" rings={(grants.current?.data ?? []).map((g) => g.mode !== 'HUMAN_OVERRIDE')} />{/snippet}
  <Load of={[grants.current, tasks.current]}>
    {#if all.length}
      <div class="acts gap"><button class="primary" disabled={!act.ready} onclick={verify}>{act.busy ? 'Looking…' : 'Look for cracks'}</button><button disabled={saving} onclick={save}>{saving ? 'Packing…' : 'Take the past with you'}</button></div>
      <p role="status" class="gold">{checked ? `No crack. All ${many(checked.n, 'crossing')} are as they happened. Looked ${when(checked.at)}.` : ''}</p>
      {#if cracked}<p role="alert" class="bad">There is a crack. {cracked} was changed after it crossed. <a class="link" href={href(slug, 'records', cracked)}>Look at {cracked}</a></p>{:else}<Answer {act} />{/if}
      {#if problem}<p role="alert" class="bad">It did not come along. {problem}</p>{/if}
    {/if}
    {#if one}<p class="gap">Only {one} is shown. <a class="link" href={href(slug, 'records')}>Look at all of them</a></p>{:else}<Find bind:value={find} total={all.length} what="crossings" />{/if}
    {#key one}
      <Rows {rows} id={(g) => g.grant_key} first={20} look="chain">
        {#snippet row(g)}
          <details {@attach open}>
            <summary><span class="what"><b><Marked text={names.get(g.task_key) ?? g.task_key} /></b><small>{upper(when(g.issued_at))}, <Landed grant={g} inside />{#if cracked === g.grant_key}. <span class="bad">This one was changed</span>{/if}</small></span><span class="mono">{g.grant_hash.slice(0, 16)}</span></summary>
            <dl class="facts">
              <div><dt>Record</dt><dd><span class="mono">{g.grant_key}</span>, <a class="link" href={href(slug, 'task', g.task_key)}>{g.task_key}</a>, <a class="link" href={href(slug, 'plan', g.spec_key, g.rev)}>{g.spec_key}, cycle {g.rev}</a></dd></div>
              <div><dt>The launch, its spectrum</dt><dd class="mono">{g.artifact_hash}</dd></div>
              <div><dt>Where the work is</dt><dd><Place uri={g.artifact_uri} /></dd></div>
              {#if g.approved_by}<div><dt>Who said yes</dt><dd><Marked text={g.approved_by} /></dd></div>{/if}
              {#if g.override_reasons_json?.length}<div><dt>What stayed dark</dt><dd>{#each g.override_reasons_json as r, i (i)}<p>{why(r)}: <Marked text={r.detail} /></p>{/each}</dd></div>{/if}
              <div><dt>The signals that count</dt><dd class="mono">{g.attestation_ids.join(', ') || 'None'}</dd></div>
              <div><dt>Its mark in time</dt><dd class="mono">{g.grant_hash}</dd></div>
              <div><dt>The one before</dt><dd class="mono">{g.prev_hash === 'GENESIS' ? 'This is the first one' : g.prev_hash}</dd></div>
            </dl>
          </details>
        {/snippet}
      </Rows>
    {/key}
    {#if !rows.length}<p class="calm">{one ? 'No such crossing is here.' : find ? `Nothing here is called “${find}”.` : 'Nothing has crossed it yet. Time begins with the first.'}</p>{/if}
  </Load>
</Page>

<style>
  .gap { margin: 24px 0 14px; }
  :global(.chain) { margin: 24px 0 0 6px; border-left: 1px solid transparent; border-image: linear-gradient(rgba(255, 226, 160, .5), rgba(236, 232, 222, .06)) 1; }
  :global(.chain > li) { position: relative; padding-left: 14px; }
  :global(.chain > li:not(.more))::before { content: ""; position: absolute; left: -4px; top: 30px; width: 7px; height: 7px; border-radius: 50%; background: var(--lit); box-shadow: 0 0 9px 1px rgba(255, 226, 160, .5); }
  summary { display: grid; gap: 2px 32px; padding: 12px; border-radius: 16px; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  .facts { padding: 6px 12px 22px; max-width: 62ch; }
  @media (hover: hover) { summary:hover { background: rgba(236, 232, 222, .06); } }
  @media (min-width: 680px) { summary { grid-template-columns: minmax(0, 1fr) 10rem; align-items: center; } }
</style>
