<script lang="ts">
  import { paintHole } from '../lib/hole.ts';
  /** A picture of a black hole. It is drawn once and stands still. */
  let { radius }: { radius: number } = $props();
  let canvas: HTMLCanvasElement;
  $effect(() => paintHole(canvas, radius));
</script>

<canvas bind:this={canvas} aria-hidden="true"></canvas>

<style>
  canvas { display: block; max-width: none; pointer-events: none; }
</style>
