<script lang="ts">
  import { dateTime, fileName } from '../lib/copy.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import type { Query } from '../lib/query.svelte.ts';
  import { attestationsQuery, fileQuery } from '../lib/resources.ts';
  import { reasonList } from '../lib/facts.ts';
  import type { Fact } from '../lib/facts.ts';
  import type { Grant } from '../lib/types.ts';
  import Disclosure from './Disclosure.svelte';
  import Exact from './Exact.svelte';
  import Facts from './Facts.svelte';
  import Info from './Info.svelte';
  import Key from './Key.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';
  import Stamp from './Stamp.svelte';
  import SubmittedFile from './SubmittedFile.svelte';

  let { slug, grant, source, title, spec, level = 'h2' }: { slug: string; grant: Grant; /** The list that this receipt came from. */ source: Query<Grant[]> | null; title: string; /** Name of the spec it followed. */ spec: string; level?: 'h2' | 'h4' } = $props();
  let open = $state(false);
  /** Read when somebody opens the receipt. */
  const file = useQuery(() => (open ? fileQuery(slug, grant.task_key) : null));
  /** The receipt holds ids. People know a result by its number. */
  const results = useQuery(() => (open ? attestationsQuery(slug, grant.task_key) : null));
  const finished = $derived<Fact[]>([
    { name: 'Task', text: title, key: grant.task_key },
    { name: 'Followed the spec', text: `${spec}, version ${grant.rev}`, key: grant.spec_key },
    ...(grant.approved_by ? [{ name: 'Approved by', text: grant.approved_by === 'you' ? 'You' : grant.approved_by }] : [{ name: 'Approved by', text: 'Nobody had to: all checks passed' }]),
    ...(grant.override_reasons_json ? [{ name: 'Points that were open', text: reasonList(grant.override_reasons_json), term: 'override' as const }] : []),
  ]);
  const chain = $derived<Fact[]>([
    grant.prev_hash === 'GENESIS' ? { name: 'Receipt before it', text: 'None, this is the first one' } : { name: 'Code of the receipt before it', hash: grant.prev_hash },
    { name: 'Code of this receipt', hash: grant.grant_hash },
  ]);
</script>

<article class="panel receipt" aria-label="Receipt for {title}">
  <div class="spread"><Key code={grant.grant_key} /><Stamp code={grant.mode} /></div>
  <svelte:element this={level} class="title">{title}</svelte:element>
  <p class="dim meta"><span>{fileName(grant.artifact_uri)}</span><span>{dateTime(grant.issued_at)}</span></p>
  <div class="details">
    <Disclosure title="Receipt details" bind:open>
      <div class="well proof">
        <Facts rows={finished} />
        <div>
          <strong>The submitted file</strong>
          <QueryView query={file.current} what="the file">
            {#snippet skeleton()}<Skeleton shape="lines" count={6} />{/snippet}
            {#snippet children(f)}
              {#if f}<SubmittedFile {slug} file={f} uri={grant.artifact_uri} hash={grant.artifact_hash} onreload={() => file.current?.refresh()} use="receipt" />{:else}<p>Deliver has no copy of this file.</p>{/if}
            {/snippet}
          </QueryView>
        </div>
        <div>
          <strong>Check results it relies on<Info id="attestation" /></strong>
          {#if grant.attestation_ids.length}
            <QueryView query={results.current} what="the check results">
              {#snippet skeleton()}<Skeleton shape="lines" count={1} />{/snippet}
              {#snippet children(rows)}
                <ul>{#each grant.attestation_ids as id (id)}{const found = $derived(rows.find((a) => a.id === id))}<li>{#if found}<Key code={found.att_key} />{:else}A result that cannot be found{/if}</li>{/each}</ul>
              {/snippet}
            </QueryView>
          {:else}<p>None</p>{/if}
        </div>
        <div><strong>Place in the receipt chain<Info id="chain" /></strong><Facts rows={chain} /></div>
        <Exact what="record" caption="This receipt, exactly as Deliver stored it" data={grant} query={source} />
      </div>
    </Disclosure>
  </div>
</article>

<style>
  .receipt { gap: var(--sp2); padding-bottom: var(--sp2); }
  .receipt .title { margin: 0; font-size: var(--h3); font-weight: 600; letter-spacing: -.02em; line-height: 1.25; }
  /* The name of the file has its own line, so it is not cut off. */
  .meta { display: grid; }
  .details { border-top: 1px solid var(--line); }
  .proof { display: grid; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  .proof > div { display: grid; gap: var(--sp2); }
  .proof > :global(* + *) { border-top: 1px solid var(--line); padding-top: var(--sp3); }
  .proof ul { display: flex; flex-wrap: wrap; gap: var(--sp1) var(--sp4); }
</style>
