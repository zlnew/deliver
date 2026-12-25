<script lang="ts">
  import Marked from './Marked.svelte';
  /** An address that somebody else wrote. Only a web address can be opened. */
  let { uri }: { uri: string } = $props();
</script>

{#if /^https?:\/\//i.test(uri)}<a class="mono" href={uri} target="_blank" rel="noopener noreferrer"><Marked text={uri} /><span class="sr"> (opens in a new tab)</span></a>{:else}<span class="mono"><Marked text={uri} /></span>{/if}

<style>
  a { text-decoration: underline; text-underline-offset: 3px; }
</style>
