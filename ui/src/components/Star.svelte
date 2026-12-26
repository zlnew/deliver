<script lang="ts" module>
  /** What is known about one requirement of a plan. */
  export type Proof = 'proven' | 'none' | 'failed';
</script>

<script lang="ts">
  import Sigil from './Sigil.svelte';
  /** The sign of a plan: as much of the star shines as is proven. */
  let { proof, draft = false }: { proof: Proof[]; draft?: boolean } = $props();
</script>

<Sigil of={draft ? 'nebula' : 'star'} lit={proof.filter((p) => p === 'proven').length / Math.max(1, proof.length)} />
