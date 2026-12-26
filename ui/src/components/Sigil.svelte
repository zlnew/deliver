<script lang="ts" module>
  export type Sigil = 'star' | 'nebula' | 'planet' | 'eclipse' | 'signal' | 'horizon' | 'beacon' | 'silent';
  /** The lit part of a globe, like the phases of the moon. */
  export const phase = (share: number, r: number): string => {
    const p = Math.max(0.09, Math.min(0.93, share));
    return `M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${Math.abs(1 - 2 * p) * r} ${r} 0 0 ${p < 0.5 ? 0 : 1} 0 ${-r}Z`;
  };
  export const DUST = [[-11, 5, 1], [-7, -9, 1.3], [1, -13, .8], [9, -8, 1.5], [13, 2, 1], [7, 10, 1.2], [-3, 13, .8], [-13, -3, .7], [2, 1, 1.1], [-4, 4, .7], [5, -3, .7]] as const;
</script>

<script lang="ts">
  /** Every sign is the logo again: one dark circle, and how much light is on its edge. Light comes from the
   *  upper right, as in "First light". Gold is only there where something is proven. */
  let { of, lit = 0, size = 48 }: { of: Sigil; /** From 0 to 1, for a star and a planet. */ lit?: number; size?: number } = $props();
  const id = $props.id();
  const R = 13;
</script>

<svg width={size} height={size} viewBox="-24 -24 48 48" aria-hidden="true">
  <defs><radialGradient id="{id}-g"><stop offset=".3" stop-color="#ffe2a0" stop-opacity=".42" /><stop offset="1" stop-color="#ffe2a0" stop-opacity="0" /></radialGradient>
    <radialGradient id="{id}-c"><stop stop-color="#ece8de" stop-opacity=".2" /><stop offset="1" stop-color="#ece8de" stop-opacity="0" /></radialGradient></defs>
  {#if of === 'star' || of === 'planet'}
    {const r = $derived(of === 'star' ? R : 7)}
    {#if of === 'planet'}<path class="way" d="M-22 9Q0 19 22 -9" />{/if}
    {#if lit > 0}<circle r={r + 10 * lit} fill="url(#{id}-g)" />{/if}
    <circle class="body" {r} />
    {#if lit >= 1}{#if of === 'star'}<path class="rays" d="M0 -24L.9 0L0 24L-.9 0ZM-24 0L0 -.9L24 0L0 .9Z" />{/if}<circle class="light" {r} />{:else if lit > 0}<path class="light" transform="rotate(-42)" d={phase(lit, r)} />{/if}
  {:else if of === 'eclipse'}
    <path class="way" d="M-22 9Q0 19 22 -9" /><circle class="corona" r="8.500" /><circle class="shade" r="7" />
  {:else if of === 'nebula'}
    <circle r="20" fill="url(#{id}-c)" />{#each DUST as [cx, cy, r], i (i)}<circle class="dust" {cx} {cy} {r} />{/each}
  {:else if of === 'signal'}
    <circle cx="8" cy="-8" r="13" fill="url(#{id}-g)" /><circle class="light" cx="8" cy="-8" r="4" /><path class="ray" d="M0 -9A8 8 0 0 0 9 0M-6 -10A14 14 0 0 0 10 6M-12 -11A20 20 0 0 0 11 12" />
  {:else if of === 'horizon'}
    <ellipse class="way" rx="21" ry="6" transform="rotate(-14)" /><circle class="hole" r="9.500" /><path class="light-edge" transform="rotate(-14)" d="M-9.500 0A9.500 9.500 0 0 1 9.500 0" /><path class="near" transform="rotate(-14)" d="M-21 0A21 6 0 0 0 21 0" />
  {:else}
    <circle class={of === 'silent' ? 'body' : 'see'} r="4" />{#if of === 'beacon'}<path class="edge" d="M7.800 -7.800A11 11 0 0 1 7.800 7.800M-7.800 7.800A11 11 0 0 1 -7.800 -7.800" /><path class="way" d="M13 -13A18.400 18.400 0 0 1 13 13M-13 13A18.400 18.400 0 0 1 -13 -13" />{/if}
  {/if}
</svg>

<style>
  svg { flex: none; display: block; overflow: visible; fill: none; stroke-linecap: round; }
  .body { fill: #0d0d0b; stroke: #6f6a5f; stroke-width: 1.2; }
  .light, .light-edge { fill: var(--lit); }
  .light-edge { fill: none; stroke: var(--lit); stroke-width: 1.6; }
  .way { stroke: rgba(236, 232, 222, .24); stroke-width: 1.1; }
  .rays { fill: #fff3d0; opacity: .8; }
  .edge { stroke: #cfc9bb; stroke-width: 1.4; }
  .ray { stroke: var(--lit); stroke-width: 1.2; opacity: .5; }
  .see { fill: var(--ink); }
  .dust { fill: #cfc9bb; opacity: .75; }
  .corona { stroke: var(--red); stroke-width: 1.8; }
  .shade, .hole { fill: #060605; }
  .near { stroke: #cfc9bb; stroke-width: 1.2; }
</style>
