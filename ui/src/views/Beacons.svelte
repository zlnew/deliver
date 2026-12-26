<script lang="ts">
  import Page from '../components/Page.svelte';
  let { slug }: { slug: string } = $props();
</script>

<Page title="Beacons" lead={`A beacon listens for events in ${slug}.`} />
