<script lang="ts">
  import { onMount } from 'svelte';
  /** The same faint stars behind every page. They stand still. */
  let canvas: HTMLCanvasElement;
  let seed = 11;
  const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const stars = Array.from({ length: 120 }, () => ({ x: next(), y: next(), near: 0.15 + next() ** 2 * 0.85, gold: next() > 0.77 }));

  /** Drawn once for each size of the window. After that it costs nothing. */
  function paint(): void {
    const g = canvas.getContext('2d');
    const [width, height] = [innerWidth, innerHeight];
    if (!g) return;
    const density = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    g.scale(density, density);
    const count = Math.round(stars.length * Math.max(0.42, Math.min(1, (width * height) / 1_100_000)));
    for (const { x, y, near, gold } of stars.slice(0, count)) {
      // Behind the text they are fainter.
      const beside = width < 900 ? 0.5 : 0.35 + 0.65 * Math.min(1, Math.max(0, (Math.abs(x - 0.5) - 0.22) / 0.2));
      g.globalAlpha = (0.08 + 0.3 * near) * beside;
      g.fillStyle = gold ? '#e0cb80' : '#ece8de';
      g.beginPath();
      g.arc(x * width, y * height, 0.4 + near * 0.5, 0, 7);
      g.fill();
    }
  }
  onMount(paint);
</script>

<svelte:window onresize={paint} />
<div aria-hidden="true"></div>
<canvas bind:this={canvas} aria-hidden="true"></canvas>

<!-- The light of every picture, painted once. The pictures use it by name. -->
<svg width="0" height="0" aria-hidden="true">
  <radialGradient id="glow"><stop stop-color="#ffe2a0" stop-opacity=".75" /><stop offset=".3" stop-color="#ffe2a0" stop-opacity=".25" /><stop offset="1" stop-color="#ffe2a0" stop-opacity="0" /></radialGradient>
  <radialGradient id="halo"><stop offset=".3" stop-color="#ffe2a0" stop-opacity=".42" /><stop offset="1" stop-color="#ffe2a0" stop-opacity="0" /></radialGradient>
  <radialGradient id="skin" cx=".62" cy=".36"><stop stop-color="#fffdf6" /><stop offset=".55" stop-color="#fff0c4" /><stop offset="1" stop-color="#e3c987" /></radialGradient>
  <radialGradient id="cloud"><stop stop-color="#ece8de" stop-opacity=".17" /><stop offset=".5" stop-color="#ece8de" stop-opacity=".055" /><stop offset="1" stop-color="#ece8de" stop-opacity="0" /></radialGradient>
  <radialGradient id="mist"><stop stop-color="#ece8de" stop-opacity=".2" /><stop offset="1" stop-color="#ece8de" stop-opacity="0" /></radialGradient>
  <linearGradient id="beam"><stop stop-color="#fff3d0" stop-opacity=".95" /><stop offset="1" stop-color="#fff3d0" stop-opacity="0" /></linearGradient>
</svg>

<style>
  svg { position: absolute; }
  div, canvas { position: fixed; inset: 0; pointer-events: none; }
  canvas { z-index: -2; width: 100%; height: 100%; }
  div {
    z-index: -3;
    background: radial-gradient(70vw 60vh at 88% -8%, rgba(212, 184, 94, .15), transparent 70%), radial-gradient(60vw 70vh at 4% 104%, rgba(190, 140, 80, .1), transparent 70%),
      linear-gradient(118deg, transparent 34%, rgba(236, 232, 222, .028) 48%, transparent 62%);
  }
</style>
