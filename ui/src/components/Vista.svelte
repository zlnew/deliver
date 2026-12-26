<script lang="ts">
  import { wide } from '../lib/ui.svelte.ts';
  import type { Light } from '../lib/words.ts';
  import Hole from './Hole.svelte';
  import type { Glow } from './Sign.svelte';
  import { DUST, phase } from './Sigil.svelte';

  /** The sky of one page: what the page is about, and how it is right now. It is only a picture: all that
   *  it says is also written on the page. */
  type Props = { of: 'star'; /** How much is proven, from 0 to 1. */ lit: number; planets?: Light[] } | { of: 'nebula' } | { of: 'probe'; glow: Glow }
    | { of: 'horizon'; /** Each record, oldest first, and if it crossed with all its proof. */ rings: boolean[] }
    | { of: 'pulsar'; /** A beacon listens. */ on: boolean; /** A pulse is on its way now. */ sending: boolean; /** The newest pulse. */ last?: string };
  const props: Props = $props();

  const id = $props.id();
  const size = $derived(wide.current ? 340 : 150);
  const hole = $derived(wide.current ? 26 : 9);
  const rings = $derived(props.of === 'horizon' ? props.rings.slice(-26) : []);
  /** Like the rings of a tree: the newest one is outside. */
  const step = $derived(Math.min(7, (wide.current ? 58 : 20) / Math.max(1, rings.length)));
  const at = (i: number, all: number): { x: number; y: number } => {
    const a = (i / all) * Math.PI * 2 + 0.5;
    return { x: 66 * Math.cos(a), y: 21 * Math.sin(a) };
  };

</script>

<div class="vista" aria-hidden="true" style:width="{size}px" style:height="{size}px">
  {#if props.of === 'horizon'}<div class="hole"><Hole radius={hole} /></div>{/if}
  <svg viewBox="-100 -100 200 200" width={size} height={size}>
    <defs>
      <radialGradient id="{id}-g"><stop stop-color="#ffe2a0" stop-opacity=".75" /><stop offset=".3" stop-color="#ffe2a0" stop-opacity=".25" /><stop offset="1" stop-color="#ffe2a0" stop-opacity="0" /></radialGradient>
      <radialGradient id="{id}-s" cx=".62" cy=".36"><stop stop-color="#fffdf6" /><stop offset=".55" stop-color="#fff0c4" /><stop offset="1" stop-color="#e3c987" /></radialGradient>
      <radialGradient id="{id}-c"><stop stop-color="#ece8de" stop-opacity=".17" /><stop offset=".5" stop-color="#ece8de" stop-opacity=".055" /><stop offset="1" stop-color="#ece8de" stop-opacity="0" /></radialGradient>
      <linearGradient id="{id}-b"><stop stop-color="#fff3d0" stop-opacity=".95" /><stop offset="1" stop-color="#fff3d0" stop-opacity="0" /></linearGradient>
    </defs>
    {#if props.of === 'star'}
      {const lit = $derived(props.lit)}
      {const planets = $derived(props.planets)}
      {#if lit > 0}<circle r={38 + 60 * lit} fill="url(#{id}-g)" opacity={0.25 + 0.75 * lit} />{/if}
      {#if lit >= 1}<path class="rays" d="M0 -76L1.300 0L0 76L-1.300 0ZM-88 0L0 -1.300L88 0L0 1.300Z" />{/if}
      {#if planets?.length}<g transform="rotate(-16)"><ellipse class="way" rx="66" ry="21" />
        {#each planets.slice(0, 14) as p, i (i)}{const spot = $derived(at(i, Math.min(14, planets.length)))}<circle class={p} cx={spot.x} cy={spot.y} r="3.200" />{/each}</g>{/if}
      <circle class="body" r="17" />
      {#if lit >= 1}<circle r="17" fill="url(#{id}-s)" />{:else if lit > 0}<path transform="rotate(-42)" d={phase(lit, 17)} fill="url(#{id}-s)" />{:else}<path class="rim" d="M4 -16.500A17 17 0 0 1 16.500 4" />{/if}
    {:else if props.of === 'nebula'}
      <g transform="rotate(-24)"><ellipse rx="92" ry="44" fill="url(#{id}-c)" /><ellipse cx="22" cy="-8" rx="52" ry="30" fill="url(#{id}-c)" /><ellipse cx="-30" cy="10" rx="40" ry="22" fill="url(#{id}-c)" /></g>
      {#each DUST as [x, y, r], i (i)}<circle class="dust" cx={x * 3} cy={y * 1.9} r={r * 1.5} />{/each}
    {:else if props.of === 'probe'}
      {const { glow } = $derived(props)}
      {#if glow === 'lit' || glow === 'eyes'}<circle cx="16" cy="-16" r={glow === 'lit' ? 82 : 58} fill="url(#{id}-g)" opacity={glow === 'lit' ? 0.9 : 0.5} />{/if}
      <g class={['craft', glow]} transform="translate(4 -4) scale(.78)"><path d="M-3 -23L-62 -6M0 -12L-48 33M8 -2L-10 58M25 1L42 54" /><circle class="globe" cx="16" cy="-16" r="21" />
        {#if glow === 'lit'}<circle class="skin" cx="16" cy="-16" r="21" fill="url(#{id}-s)" />{:else if glow === 'eyes'}<path class="skin" transform="translate(16 -16) rotate(-42)" d={phase(0.34, 21)} fill="url(#{id}-s)" />{/if}</g>
    {:else if props.of === 'horizon'}
      <g transform="scale(1 .3)">{#each rings as whole, i (rings.length - i)}<circle class={['ring', { whole, newest: i === rings.length - 1 }]} r={(wide.current ? 76 : 56) + (i + 1) * step} style:--old={1 - (i + 1) / rings.length} />{/each}</g>
    {:else}
      <!-- On a phone the beams lie flat, so they never cross the words. -->
      <g transform="rotate({wide.current ? -34 : -68})">
        <ellipse class="field" cy="-21" rx="13" ry="21" transform="rotate(90)" /><ellipse class="field" cy="21" rx="13" ry="21" transform="rotate(90)" />
        {#if props.on}{#key props.last}<g class={['beams', { sending: props.sending }]}>{#each [0, 180] as turn (turn)}<path transform="rotate({turn - 90})" d="M4 -1.200L98 -13Q101 0 98 13L4 1.200Z" fill="url(#{id}-b)" />{/each}</g>{/key}{/if}
      </g>
      {#if props.on}<circle r="24" fill="url(#{id}-g)" /><circle r="6.500" fill="url(#{id}-s)" />{:else}<circle class="body" r="6.500" />{/if}
    {/if}
  </svg>
</div>

<style>
  .vista { position: relative; pointer-events: none; }
  svg { display: block; overflow: visible; fill: none; }
  .hole { position: absolute; inset: 0; display: grid; place-items: center; }
  .hole + svg { position: relative; }
  .rays { fill: #fff3d0; opacity: .6; }
  .way, .field { stroke: rgba(236, 232, 222, .17); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .body { fill: #0d0d0b; stroke: #6f6a5f; stroke-width: 1; }
  .rim { stroke: #cfc9bb; stroke-width: 1.4; stroke-linecap: round; }
  .dust { fill: #cfc9bb; opacity: .6; }
  .none { fill: #0d0d0b; stroke: #a49f94; stroke-width: 1; }
  .proven { fill: var(--lit); }
  .failed { fill: #060605; stroke: var(--red); stroke-width: 1.6; }
  /* One that crossed on somebody's word gives no light. */
  .ring { stroke: #a49f94; stroke-width: 1; stroke-dasharray: 3 7; vector-effect: non-scaling-stroke; opacity: .5; }
  .whole { stroke: #ffe2a0; stroke-dasharray: none; opacity: calc(.72 - .5 * var(--old)); }
  .newest.whole { stroke: #fff3d0; stroke-width: 1.5; opacity: 1; }
  .craft { stroke: #a49f94; stroke-width: 2.6; stroke-linecap: round; }
  .craft.lit, .craft.eyes { stroke: var(--lit); }
  .craft.over { opacity: .4; }
  .globe { fill: #0d0d0b; }
  .eclipsed .globe { fill: #060605; stroke: var(--red); stroke-width: 4.5; }
  .skin { stroke: none; }
  .beams { opacity: .3; animation: flash 1.6s ease-out; }
  .beams.sending { opacity: .75; animation: none; }
  @keyframes flash { 0% { opacity: .3; } 14% { opacity: 1; } }
</style>
