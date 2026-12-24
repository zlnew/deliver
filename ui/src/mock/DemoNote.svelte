<script lang="ts">
  let { where }: { where: 'connection' | 'help' | 'guide' } = $props();
</script>

{#if where === 'connection'}<p>This is a demo with made-up data.</p>
{:else if where === 'help'}<p class="dim">This is a demo. All companies, files and people in it are made up. Reload the page to start over.</p>
{:else}<p class="dim">This is a demo with made-up data. Try everything, you cannot break anything.</p>{/if}
