<script lang="ts">
  import type { Snippet } from 'svelte';
  import Pane from '../components/Pane.svelte';
  /** A whole page with one thing to say: no projects, unknown project, server trouble. */
  let { name, title, children }: { name: string; title: string; children: Snippet } = $props();
</script>

<Pane {name}>
  <h1 tabindex="-1">{title}</h1>
  <section class="panel">{@render children()}</section>
</Pane>
