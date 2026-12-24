<script lang="ts">
  import ActionError from '../components/ActionError.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Info from '../components/Info.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Key from '../components/Key.svelte';
  import Receipt from '../components/Receipt.svelte';
  import Why from '../components/Why.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { plural } from '../lib/copy.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { grantsQuery } from '../lib/resources.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import { Submission } from '../lib/submission.svelte.ts';

  let { slug }: { slug: string } = $props();
  const PAGE = 30;
  const grants = useQuery(() => grantsQuery(slug));
  const names = useTitles(() => slug);
  const titles = $derived(names.current);
  const taskKey = $derived(router.route.params['task'] ?? '');
  const newest = $derived([...(grants.current?.data ?? [])].reverse());
  const rows = $derived(newest.filter((g) => !taskKey || g.task_key === taskKey));
  let shown = $state(PAGE);

  let verifying = $state(false);
  let submission = $state.raw(new Submission());
  let verified = $state<number | null>(null);
  const broken = $derived(submission.error?.details['grant_key']);
  const brokenTitle = $derived(titles.get(grants.current?.data?.find((g) => g.grant_key === broken)?.task_key ?? '') ?? 'a finished task');
  async function verify(): Promise<void> {
    submission = new Submission();
    verified = null;
    verifying = true;
    verified = (await submission.send((o) => client.api.verifyGrants(slug, o)))?.verified ?? null;
  }
</script>

<div class="toolbar stack">
  <p class="dim">Verify tests that no receipt was changed or removed since it was made.<Info id="chain" /></p>
  <div class="row">
  <select aria-label="Task" value={taskKey} onchange={(e) => router.setParams({ task: e.currentTarget.value })}>
    <option value="">All finished tasks</option>{#each newest as g (g.grant_key)}<option value={g.task_key}>{titles.get(g.task_key) ?? 'Finished task'}</option>{/each}
  </select>
  <button disabled={!connection.canWrite || !newest.length} onclick={verify}>Verify receipts</button>
  </div>
  <Why />
</div>
<QueryView query={grants.current} what="receipts">
  {#snippet skeleton()}<Skeleton shape="cards" count={2} />{/snippet}
  {#snippet children(all)}
    {#if rows.length}
      <div class="pair">
        {#each rows.slice(0, shown) as g (g.grant_key)}<Receipt {slug} grant={g} source={grants.current} title={titles.get(g.task_key) ?? 'Finished task'} spec={titles.get(g.spec_key) ?? 'Spec'} />{/each}
      </div>
      {#if rows.length > shown}<button onclick={() => (shown += PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length}</button>{/if}
    {:else}
      <div class="cards"><div class="empty spread">
        {#if all.length}No receipt for this task.<button onclick={() => router.setParams({ task: '' })}>Show all receipts</button>{:else}<div class="stack"><h2>No receipts yet</h2><p class="dim">Each finished task leaves one receipt here, so you can always show who approved what.</p><div><a class="button primary" href={href(slug, 'tasks')}>See tasks</a></div></div>{/if}
      </div></div>
    {/if}
  {/snippet}
</QueryView>

{#if verifying}
  <Dialog title="Verify receipts" busy={submission.busy} onclose={() => (verifying = false)}>
    <div class="result" role="status">
      {#if submission.busy}<p class="dim">Checking every receipt…</p>
      {:else if verified !== null}<p class="ok"><strong>All good. {plural(verified, 'receipt')} verified.</strong></p><p>No receipt was changed or removed.</p>
      {:else if typeof broken === 'string'}<p class="bad"><strong>The receipt for “{brokenTitle}” was changed after it was made.</strong></p><p><Key code={broken} /></p><p>Do not rely on this receipt or on later ones. Send this message to the person who gave you access.</p>{/if}
    </div>
    {#if !broken}<ActionError {submission} />{/if}
  </Dialog>
{/if}

<style>
  .row select { flex: 1 1 160px; }
  .result { min-height: 48px; display: grid; gap: var(--sp2); align-content: start; }
</style>
