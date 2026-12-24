<script lang="ts">
  import PageHead from '../components/PageHead.svelte';
  import Pane from '../components/Pane.svelte';
  import Tabs from '../components/Tabs.svelte';
  import { settle } from '../lib/motion.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import References from './References.svelte';
  import SpecPanel from './SpecPanel.svelte';

  let { slug }: { slug: string } = $props();
  const tab = $derived(router.route.path[0] === 'references' ? 'references' : 'specs');
  const tabs = $derived([
    { id: 'specs', title: 'Specs', href: href(slug, 'specs') },
    { id: 'references', title: 'References', href: href(slug, 'specs', ['references']) },
  ]);
</script>

<Pane name="{slug}/specs">
  <PageHead title="Specs" lead="The rules that finished work must follow. A version counts only after you approve it." term="spec" />
  <Tabs label="Specs sections" {tabs} current={tab} />
  {#key tab}
    <div class="section" in:settle>{#if tab === 'references'}<References {slug} />{:else}<SpecPanel {slug} />{/if}</div>
  {/key}
</Pane>

<style>
  .section { display: grid; gap: inherit; grid-template-columns: minmax(0, 1fr); }
</style>
