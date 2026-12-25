<script lang="ts">
  import PageHead from '../components/PageHead.svelte';
  import Pane from '../components/Pane.svelte';
  import Tabs from '../components/Tabs.svelte';
  import { settle } from '../lib/motion.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import Audit from './Audit.svelte';
  import Grants from './Grants.svelte';
  import Webhooks from './Webhooks.svelte';

  let { slug }: { slug: string } = $props();
  const tab = $derived(['events', 'webhooks'].find((t) => t === router.route.path[0]) ?? 'grants');
  const tabs = $derived([
    { id: 'grants', title: 'Receipts', href: href(slug, 'ledger') },
    { id: 'events', title: 'History', href: href(slug, 'ledger', ['events']) },
    { id: 'webhooks', title: 'Notifications', href: href(slug, 'ledger', ['webhooks']) },
  ]);
</script>

<Pane name="{slug}/ledger">
  <PageHead title="Records" lead="Proof of what was finished, who approved it, and which systems were told." term="grant" />
  <Tabs label="Records sections" {tabs} current={tab} />
  {#key tab}
    <div class="section" in:settle>
      {#if tab === 'grants'}<Grants {slug} />{:else if tab === 'events'}<Audit {slug} />{:else}<Webhooks {slug} />{/if}
    </div>
  {/key}
</Pane>

<style>
  .section { display: grid; gap: inherit; grid-template-columns: minmax(0, 1fr); }
</style>
