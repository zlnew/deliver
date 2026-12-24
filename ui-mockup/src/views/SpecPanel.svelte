<script lang="ts">
  import ActionBar from '../components/ActionBar.svelte';
  import ApproveSpecDialog from '../components/ApproveSpecDialog.svelte';
  import Info from '../components/Info.svelte';
  import Key from '../components/Key.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Why from '../components/Why.svelte';
  import Stamp from '../components/Stamp.svelte';
  import { connection } from '../lib/connection.svelte.ts';
  import { KIND_LABEL, dateTime, label } from '../lib/copy.ts';
  import { criterionText, diffRequirements } from '../lib/domain.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { projectQuery, specDetailQuery, specsQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import type { RefMeta, SpecRow } from '../lib/types.ts';

  let { slug }: { slug: string } = $props();
  const FOLD = 4;

  const specs = useQuery(() => specsQuery(slug));
  const project = useQuery(() => projectQuery(slug));
  const hasDraft = (s: SpecRow): boolean => s.revisions.some((r) => r.status === 'DRAFT');
  /** A draft waiting for approval is the reason to come here, so it opens first. */
  const rows = $derived([...(specs.current?.data ?? [])].sort((a, b) => Number(hasDraft(b)) - Number(hasDraft(a)) || a.spec_key.localeCompare(b.spec_key)));
  const spec = $derived(rows.find((s) => s.spec_key === router.route.path[0]) ?? rows[0]);
  const defaultRev = $derived((spec?.revisions.find((r) => r.status === 'DRAFT') ?? spec?.revisions.find((r) => r.status === 'APPROVED') ?? spec?.revisions.at(-1))?.rev ?? 1);
  const rev = $derived.by(() => {
    const asked = Number(router.route.params['rev']);
    return spec?.revisions.some((r) => r.rev === asked) ? asked : defaultRev;
  });
  const status = $derived(spec?.revisions.find((r) => r.rev === rev)?.status);

  const current = useQuery(() => (spec ? specDetailQuery(slug, spec.spec_key, rev) : null));
  const previous = useQuery(() => (spec && rev > 1 ? specDetailQuery(slug, spec.spec_key, rev - 1) : null));
  const refs = $derived.by((): RefMeta[] => {
    const all = current.current?.data?.reqs.flatMap((r) => r.refs) ?? [];
    return [...new Map(all.map((r) => [r.ref_key, r])).values()];
  });

  let showAll = $state(false);
  let approving = $state(false);
  const summary = (s: SpecRow): string => {
    const newest = s.revisions.at(-1);
    return newest ? `version ${newest.rev}` : '';
  };
</script>

<QueryView query={specs.current} what="specs">
  {#snippet skeleton()}<Skeleton shape="panel" />{/snippet}
  {#snippet children(_data)}
    {#if !spec}
      <div class="cards"><div class="empty stack"><h2>No specs yet</h2><p class="dim">A spec is the written agreement of what has to be made. It appears here when somebody writes a draft. You then read it and approve it.</p></div></div>
    {:else}
      {#if rows.length > 1}
        <ul class="cards specs">
          {#each showAll ? rows : rows.slice(0, FOLD) as s (s.spec_key)}
            <li>
              <a href={href(slug, 'specs', [s.spec_key])} class={{ selected: s.spec_key === spec.spec_key }} aria-current={s.spec_key === spec.spec_key ? 'true' : undefined}>
                <span class="name"><strong>{s.title}</strong><span class="dim about"><Key code={s.spec_key} /> · {summary(s)}</span></span>
                <Stamp code={s.revisions.at(-1)?.status ?? ''} />
              </a>
            </li>
          {/each}
        </ul>
        {#if rows.length > FOLD}<button class="flat more" onclick={() => (showAll = !showAll)}>{showAll ? 'Show fewer' : `Show all ${rows.length} specs`}</button>{/if}
      {/if}

      <section class="panel" aria-label={spec.title}>
        <div class="spread">
          <div><span class="number"><Key code={spec.spec_key} /><Info id="number" /></span><h2>{spec.title}</h2></div>
          <select aria-label="Version of this spec" value={rev} onchange={(e) => router.go(href(slug, 'specs', [spec.spec_key], { rev: e.currentTarget.value }), { replace: true })}>
            {#each spec.revisions as r (r.rev)}<option value={r.rev}>Version {r.rev} · {label(r.status)}</option>{/each}
          </select>
        </div>
        <QueryView query={current.current} what="this version">
          {#snippet skeleton()}<div class="rule"><Skeleton shape="lines" count={1} /><div class="reserve"></div></div>{/snippet}
          {#snippet children(detail)}
            <p>{detail.content}</p>
            {#if detail.approved_at}<small>Approved {dateTime(detail.approved_at)}{detail.approval_note ? ` · ${detail.approval_note}` : ''}</small>{/if}
            {#if status === 'DRAFT'}<p class="gold">This is a draft. Agents do not follow it until you approve it.</p>{/if}
            {#if refs.length}
              <div class="stack rule based">
                <h3>Based on<Info id="reference" /></h3>
                <div class="row">{#each refs as r (r.ref_key)}<a class="button spec chip" href={href(slug, 'specs', ['references', r.ref_key])}>{r.title}</a>{/each}</div>
              </div>
            {/if}
          {/snippet}
        </QueryView>
      </section>

      <div class="requirements">
        <div class="spread"><h2>{rev === 1 ? 'Requirements' : `Requirements, compared with version ${rev - 1}`}<Info id="requirement" /></h2></div>
          <QueryView query={current.current} what="requirements">
            {#snippet skeleton()}<Skeleton shape="cards" count={2} />{/snippet}
            {#snippet children(detail)}
              {#if rev > 1 && !previous.current?.data}
                <QueryView query={previous.current} what="version {rev - 1}">
                  {#snippet skeleton()}<Skeleton shape="cards" count={2} />{/snippet}
                  {#snippet children(_data)}{/snippet}
                </QueryView>
              {:else}
                <div class="pair">
                  {#each diffRequirements(detail.reqs, rev > 1 ? (previous.current?.data?.reqs ?? null) : null) as { req, change } (req.lineage_id)}
                    <article class="panel" aria-label={req.title}>
                      <div class="spread"><Key code={req.req_key} /><Stamp code={change} text={change === 'REMOVED' && status === 'DRAFT' ? 'Removed in this draft' : undefined} /></div>
                      {#if change === 'REMOVED'}<h3><s>{req.title}</s></h3>{:else}
                        <div class="stack tight"><h3>{req.title}</h3><p class="dim">{req.body}</p></div>
                        {#each req.criteria as c (c.lineage_id)}<div class="rule criterion"><strong>{KIND_LABEL[c.kind]}</strong><p>{criterionText(c)}</p><Key code={c.ac_key} /></div>{/each}
                      {/if}
                    </article>
                  {/each}
                </div>
              {/if}
            {/snippet}
          </QueryView>
      </div>
      {#if status === 'DRAFT' && current.current?.data}
        <ActionBar label="Draft">
          <Why float />
          <p>Version {rev} is a draft</p>
          <button class="primary" disabled={!connection.canWrite} onclick={() => (approving = true)}>Approve this version</button>
        </ActionBar>
      {/if}
    {/if}
  {/snippet}
</QueryView>

{#if approving && current.current?.data}
  <ApproveSpecDialog {slug} spec={current.current.data} onclose={() => (approving = false)} />
{/if}

<style>
  .specs li { border-bottom: 1px solid var(--line); }
  .specs li:last-child { border-bottom: 0; }
  .specs a { display: flex; align-items: center; justify-content: space-between; gap: var(--sp2); min-height: 48px; padding: var(--sp2) var(--sp4); transition: background-color var(--t-fast); }
  .specs a :global(.stamp) { flex: none; }
  .specs a:hover { background: var(--raised); }
  .specs .selected { background: var(--wash); box-shadow: inset 2px 0 var(--gold); }
  .name { display: grid; }
  .about { font-size: var(--s12); }
  .number { display: flex; align-items: center; }
  .more { justify-self: start; }
  .chip { min-height: 44px; text-align: left; }
  .reserve { height: 7rem; }
  .based { gap: var(--sp2); }
  .tight { gap: var(--sp1); }
  .criterion { display: grid; gap: 2px; }
  .requirements { display: grid; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  .requirements h2 { font-size: 1.0625rem; }
  .criterion strong { font-weight: 500; color: var(--bone); }
</style>
