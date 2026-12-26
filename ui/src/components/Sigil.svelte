<script lang="ts">
  import { BLACK, BODY, LIT, PALE, dust, oval, phase } from '../lib/shapes.ts';
  import type { Shape } from '../lib/shapes.ts';
  import Drawing from './Drawing.svelte';
  /** Every sign is the logo again: one dark circle, and how much light is on its edge. Light comes from the
   *  upper right, as in "First light". Gold is only there where something is proven. */
  let { of, lit = 0, size = 48 }: { of: 'star' | 'nebula' | 'planet' | 'signal' | 'horizon' | 'beacon'; /** From 0 to 1, for a star. */ lit?: number; size?: number } = $props();
  const WAY = { s: 'rgba(236,232,222,.24)', w: 1.1 };
  const globe = (r: number, share: number): Shape[] => [
    ...(share > 0 ? [{ d: oval(0, 0, r + 10 * share), f: 'url(#halo)' }] : []),
    { d: oval(0, 0, r), ...BODY, w: 1.2 },
    ...(share >= 1 ? [{ d: oval(0, 0, r), f: LIT }] : share > 0 ? [{ d: phase(share, r), f: LIT, t: 'rotate(-42)' }] : []),
  ];
  const shapes = $derived.by((): Shape[] => {
    if (of === 'star') {
      const all = globe(13, lit);
      if (lit >= 1) all.splice(2, 0, { d: 'M0-24L.9 0L0 24L-.9 0ZM-24 0L0-.9L24 0L0 .9Z', f: '#fff3d0', o: 0.8 });
      return all;
    }
    if (of === 'planet') return [{ d: 'M-22 9Q0 19 22-9', ...WAY }, ...globe(7, 1)];
    if (of === 'nebula') return [{ d: oval(0, 0, 20), f: 'url(#mist)' }, { d: dust(1, 1, 1), f: PALE, o: 0.75 }];
    if (of === 'signal') return [{ d: oval(8, -8, 13), f: 'url(#halo)' }, { d: oval(8, -8, 4), f: LIT }, { d: 'M0-9A8 8 0 0 0 9 0M-6-10A14 14 0 0 0 10 6M-12-11A20 20 0 0 0 11 12', s: LIT, w: 1.2, o: 0.5 }];
    if (of === 'beacon') return [{ d: oval(0, 0, 4), f: '#ece8de' }, { d: 'M7.800-7.800A11 11 0 0 1 7.800 7.800M-7.800 7.800A11 11 0 0 1-7.800-7.800', s: PALE, w: 1.4 }, { d: 'M13-13A18.400 18.400 0 0 1 13 13M-13 13A18.400 18.400 0 0 1-13-13', ...WAY }];
    const t = 'rotate(-14)';
    return [{ d: oval(0, 0, 21, 6), ...WAY, t }, { d: oval(0, 0, 9.5), f: BLACK }, { d: 'M-9.500 0A9.500 9.500 0 0 1 9.500 0', s: LIT, w: 1.6, t }, { d: 'M-21 0A21 6 0 0 0 21 0', s: PALE, w: 1.2, t }];
  });
</script>

<Drawing {shapes} box="-24 -24 48 48" {size} />
