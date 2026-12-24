<script lang="ts">
  import { label, tone } from '../lib/copy.ts';
  let { code, text = label(code) }: { code: string; text?: string } = $props();
</script>

<span class="stamp {tone(code)}">{text}</span>

<style>
  .stamp {
    display: inline-block; border: 1px solid currentColor; padding: var(--sp1); border-radius: 5px;
    font: 500 var(--stamp)/1.2 var(--sans); letter-spacing: .01em; overflow-wrap: normal;
  }
  .spec { border-style: dashed; }
</style>
