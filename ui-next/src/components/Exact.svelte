<script lang="ts">
  import CodeView from './CodeView.svelte';
  import Disclosure from './Disclosure.svelte';
  /** The way from a friendly view to the exact text behind it. Built only when it is opened. */
  let { what, caption, data }: { what: 'message' | 'record' | 'text'; caption: string; data: unknown } = $props();
  let open = $state(false);
  const text = $derived(open ? (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) : '');
</script>

<Disclosure title={open ? `Hide exact ${what}` : `Show exact ${what}`} bind:open>
  {#if open}<CodeView {text} {caption} what="the exact {what}" language={typeof data === 'string' ? 'text' : 'json'} />{/if}
</Disclosure>
