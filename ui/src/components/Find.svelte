<script lang="ts">
  import Icon from './Icon.svelte';
  /** Only for a list that is too long to look through. */
  let { value = $bindable(''), total, what }: { value: string; total: number; what: string } = $props();
</script>

{#if total > 12 || value}
  <div><Icon name="find" /><input type="search" aria-label="Look among {what}" placeholder="Look among {total.toLocaleString()} {what}" autocomplete="off" oninput={(e) => (value = e.currentTarget.value)} /></div>
{/if}

<style>
  div { position: relative; margin-top: 28px; max-width: 26rem; }
  div > :global(svg) { position: absolute; left: 4px; top: calc(50% - 10px); color: var(--dim); pointer-events: none; }
  input[type=search] { padding-left: 34px; }
  input::-webkit-search-cancel-button { filter: grayscale(1) invert(.6); }
</style>
