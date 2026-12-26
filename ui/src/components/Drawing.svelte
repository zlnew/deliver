<script lang="ts">
  import type { Shape } from '../lib/shapes.ts';
  /** A picture. All that it says is also written beside it. */
  let { shapes, box, size, faint = false }: { shapes: Shape[]; box: string; size: number; faint?: boolean } = $props();
</script>

<svg class={{ faint }} width={size} height={size} viewBox={box} aria-hidden="true">{#each shapes as { d, f, s, w, a, o, t, flash }, i (`${i}${flash}`)}<path class={{ flash }} {d} fill={f} stroke={s} stroke-width={w} stroke-dasharray={a} opacity={o} transform={t} />{/each}</svg>

<style>
  svg { flex: none; display: block; position: relative; overflow: visible; fill: none; stroke-linecap: round; }
  .faint { opacity: .4; }
  .flash { animation: flash 1.6s ease-out; }
  @keyframes flash { 0% { opacity: .3; } 14% { opacity: 1; } }
</style>
