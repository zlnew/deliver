<script lang="ts">
  import Page from '../components/Page.svelte';
  const COMMAND = `deliver webhook add --url https://your-tool.example/hook \\
  --events task.delivered --secret env:HOOK_SECRET`;
</script>

<Page title="Beacons" lead="When something lands, Deliver sends a pulse to your other tools. A beacon is a webhook. What they do with it is up to them." hole="corner">
  <section>
    <h2>It is quiet out here</h2>
    <p class="dim">Deliver tells nobody yet. Add a beacon with a command, where Deliver runs:</p>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre tabindex="0" aria-label="The command"><code>{COMMAND}</code></pre>
  </section>
</Page>

<style>
  section { border-top: 1px solid var(--hair); padding-top: 24px; margin-top: 40px; }
  h2 { margin-bottom: 8px; }
</style>
