<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion';
  import { VIEWS, router, sectionOf } from '../lib/router.svelte.ts';

  /** The same faint stars behind every page. They stand still. Going to another page moves along them. */
  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let height = $state(0);
  let seed = 11;
  const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const stars = Array.from({ length: 120 }, () => ({ x: next(), y: next(), near: 0.15 + next() ** 2 * 0.85, gold: next() > 0.77 }));
  const MOVE_MS = 700;
  let at = 0;

  function draw(speed = 0): void {
    const density = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.scale(density, density);
    const count = Math.round(stars.length * Math.max(0.42, Math.min(1, (width * height) / 1_100_000)));
    for (const { x, y, near, gold } of stars.slice(0, count)) {
      const span = width + 80;
      const left = (((x * span - at * 220 * near) % span) + span) % span - 40;
      // Behind the text they are fainter.
      const beside = width < 900 ? 0.5 : 0.35 + 0.65 * Math.min(1, Math.max(0, (Math.abs(left / width - 0.5) - 0.22) / 0.2));
      g.globalAlpha = (0.08 + 0.3 * near) * beside;
      g.fillStyle = gold ? '#e0cb80' : '#ece8de';
      const long = Math.min(26, Math.abs(speed) * near);
      if (long > 1.5) g.fillRect(left - long / 2, y * height, long, 1);
      else {
        g.beginPath();
        g.arc(left, y * height, 0.4 + near * 0.5, 0, 7);
        g.fill();
      }
    }
    document.documentElement.style.setProperty('--pan', at.toFixed(3));
  }

  $effect(() => {
    if (!width || !height) return undefined;
    const from = at;
    const to = Math.max(0, VIEWS.findIndex((v) => v === sectionOf(router.route.view)));
    if (from === to || prefersReducedMotion.current) {
      at = to;
      draw();
      return undefined;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - start) / MOVE_MS));
      at = from + (to - from) * (1 - (1 - t) ** 3);
      draw((to - from) * 60 * (1 - t) ** 2);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<svelte:window bind:innerWidth={width} bind:innerHeight={height} />
<div aria-hidden="true"></div>
<canvas bind:this={canvas} aria-hidden="true"></canvas>

<style>
  div, canvas { position: fixed; inset: 0; pointer-events: none; }
  canvas { z-index: -2; width: 100%; height: 100%; }
  div {
    z-index: -3;
    background: radial-gradient(70vw 60vh at calc(88% - var(--pan, 0) * 9%) -8%, rgba(212, 184, 94, .15), transparent 70%),
      radial-gradient(60vw 70vh at calc(4% - var(--pan, 0) * 5%) 104%, rgba(190, 140, 80, .1), transparent 70%),
      linear-gradient(118deg, transparent 34%, rgba(236, 232, 222, .028) 48%, transparent 62%);
  }
</style>
