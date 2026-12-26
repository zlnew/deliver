<script lang="ts">
  import { BODY, DARK, DIM, ECLIPSED, LIT, PALE, craft, dust, oval, phase } from '../lib/shapes.ts';
  import type { Glow, Shape } from '../lib/shapes.ts';
  import { wide } from '../lib/media.svelte.ts';
  import type { Light } from '../lib/words.ts';
  import Drawing from './Drawing.svelte';
  import Hole from './Hole.svelte';

  /** The sky of one page: what the page is about, and how it is right now. It is only a picture: all that
   *  it says is also written on the page. */
  type Props = { of: 'star'; /** How much is proven, from 0 to 1. */ lit: number; planets?: Light[] } | { of: 'nebula' } | { of: 'probe'; glow: Glow }
    | { of: 'horizon'; /** Each record, oldest first, and if it crossed with all its proof. */ rings: boolean[] }
    | { of: 'pulsar'; /** A beacon listens. */ on: boolean; /** A pulse is on its way now. */ sending: boolean; /** The newest pulse. */ last?: string };
  const props: Props = $props();
  const [GLOW, SKIN] = ['url(#glow)', 'url(#skin)'];
  const BALL: Record<Light, Omit<Shape, 'd'>> = { none: { f: DARK, s: DIM, w: 1 }, proven: { f: LIT }, failed: { ...ECLIPSED, w: 1.6 } };

  const size = $derived(wide.current ? 340 : 150);
  /** As wide as one pixel. */
  const thin = $derived(200 / size);
  const way = $derived({ s: 'rgba(236,232,222,.17)', w: thin });

  function star(lit: number, planets: Light[] = []): Shape[] {
    const all = Math.min(14, planets.length);
    const t = 'rotate(-16)';
    return [
      ...(lit > 0 ? [{ d: oval(0, 0, 38 + 60 * lit), f: GLOW, o: 0.25 + 0.75 * lit }] : []),
      ...(lit >= 1 ? [{ d: 'M0-76L1.300 0L0 76L-1.300 0ZM-88 0L0-1.300L88 0L0 1.300Z', f: '#fff3d0', o: 0.6 }] : []),
      ...(all ? [{ d: oval(0, 0, 66, 21), ...way, t }] : []),
      ...planets.slice(0, all).map((p, i) => {
        const a = (i / all) * Math.PI * 2 + 0.5;
        return { d: oval(66 * Math.cos(a), 21 * Math.sin(a), 3.2), ...BALL[p], t };
      }),
      { d: oval(0, 0, 17), ...BODY, w: 1 },
      lit >= 1 ? { d: oval(0, 0, 17), f: SKIN } : lit > 0 ? { d: phase(lit, 17), f: SKIN, t: 'rotate(-42)' } : { d: 'M4-16.500A17 17 0 0 1 16.500 4', s: PALE, w: 1.4 },
    ];
  }
  const nebula: Shape[] = [
    ...[oval(0, 0, 92, 44), oval(22, -8, 52, 30), oval(-30, 10, 40, 22)].map((d) => ({ d, f: 'url(#cloud)', t: 'rotate(-24)' })),
    { d: dust(3, 1.9, 1.5), f: PALE, o: 0.6 },
  ];
  /** Like the rings of a tree: the newest one is outside. One that crossed on somebody's word gives no light. */
  function rings(all: boolean[]): Shape[] {
    const some = all.slice(-26);
    const step = Math.min(7, (wide.current ? 58 : 20) / some.length);
    return some.map((whole, i) => {
      const r = (wide.current ? 76 : 56) + (i + 1) * step;
      const newest = i === some.length - 1;
      return { d: oval(0, 0, r, r * 0.3), ...(whole ? { s: newest ? '#fff3d0' : '#ffe2a0', w: newest ? 1.5 * thin : thin, o: newest ? 1 : 0.22 + (0.5 * (i + 1)) / some.length } : { s: DIM, w: thin, a: `${2 * thin} ${8 * thin}`, o: 0.5 }) };
    });
  }
  function pulsar(on: boolean, sending: boolean, last = ''): Shape[] {
    // On a phone the beams lie flat, so they never cross the words.
    const turn = wide.current ? -34 : -68;
    return [
      ...[-21, 21].map((y) => ({ d: oval(y, 0, 21, 13), ...way, t: `rotate(${turn})` })),
      ...(on ? [-90, 90].map((side) => ({ d: 'M4-1.200L98-13Q101 0 98 13L4 1.200Z', f: 'url(#beam)', o: sending ? 0.75 : 0.3, t: `rotate(${turn + side})`, ...(sending ? {} : { flash: last || 'on' }) })) : []),
      ...(on ? [{ d: oval(0, 0, 24), f: GLOW }, { d: oval(0, 0, 6.5), f: SKIN }] : [{ d: oval(0, 0, 6.5), ...BODY, w: 1 }]),
    ];
  }
  const shapes = $derived(
    props.of === 'star' ? star(props.lit, props.planets)
      : props.of === 'nebula' ? nebula
        : props.of === 'horizon' ? rings(props.rings)
          : props.of === 'pulsar' ? pulsar(props.on, props.sending, props.last)
            : [...(props.glow === 'lit' ? [{ d: oval(16, -16, 82), f: GLOW, o: 0.9 }] : props.glow === 'eyes' ? [{ d: oval(16, -16, 58), f: GLOW, o: 0.5 }] : []),
              ...craft(props.glow, 'M-3-23L-62-6M0-12L-48 33M8-2L-10 58M25 1L42 54', [16, -16, 21], [2.6, 4.5], SKIN, 'translate(4 -4)scale(.78)')],
  );
</script>

<div aria-hidden="true">
  {#if props.of === 'horizon'}<span><Hole radius={wide.current ? 26 : 9} /></span>{/if}
  <Drawing {shapes} box="-100 -100 200 200" {size} faint={props.of === 'probe' && props.glow === 'over'} />
</div>

<style>
  div { position: relative; pointer-events: none; }
  span { position: absolute; inset: 0; display: grid; place-items: center; }
</style>
