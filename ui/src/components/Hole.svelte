<script lang="ts">
  import { holeOf } from '../lib/hole.ts';
  /** A picture of a black hole. It is drawn once and stands still. */
  let { radius }: { radius: number } = $props();
  let canvas: HTMLCanvasElement;
  $effect(() => {
    const picture = holeOf(radius);
    [canvas.width, canvas.height] = [picture.width, picture.height];
    [canvas.style.width, canvas.style.height] = [picture.style.width, picture.style.height];
    canvas.getContext('2d')?.drawImage(picture, 0, 0);
  });
</script>

<canvas bind:this={canvas} aria-hidden="true"></canvas>

<style>
  canvas { display: block; max-width: none; pointer-events: none; }
</style>
