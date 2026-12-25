<script lang="ts">
  import type { Light } from '../lib/words.ts';
  /** The word for how something is lit. */
  let { state }: { state: Light } = $props();
  const WORD = { proven: 'Lit', failed: 'Eclipsed', none: 'Dark' };
  const PLAIN = { proven: 'proven', failed: 'the proof failed', none: 'no proof yet' };
</script>

<span class={['st', state]} title={PLAIN[state]}><span class="sr">{PLAIN[state]}, </span>{WORD[state]}</span>
