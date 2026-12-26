<script lang="ts">
  import type { Grant } from '../lib/types.ts';
  import { LANDED } from '../lib/words.ts';
  import Marked from './Marked.svelte';
  /** How something landed. NovaLit knows only the name of who said yes, so it says the name. */
  let { grant, inside = false }: { grant: Pick<Grant, 'mode' | 'approved_by'>; /** Inside a sentence. */ inside?: boolean } = $props();
  const words = $derived(LANDED[grant.mode]);
</script>

{#if grant.mode === 'HUMAN_OVERRIDE' && grant.approved_by}{inside ? 'crossed' : 'Crossed'} on {#if grant.approved_by === 'you'}your word{:else}the word of <Marked text={grant.approved_by} />{/if}, in the dark{:else}{inside ? words.toLowerCase() : words}{#if grant.mode === 'HUMAN_APPROVED' && grant.approved_by}{' '}from <Marked text={grant.approved_by} />{/if}{/if}
