<script lang="ts" module>
  /** What is known about one requirement of a plan. */
  export type Proof = 'proven' | 'none' | 'failed';
</script>

<script lang="ts">
  /** The sign of a plan is the plan itself, small: the star as bright as its proof, and its planets around it. */
  let { proof, draft = false }: { /** One for each requirement. */ proof: Proof[]; draft?: boolean } = $props();
  const id = $props.id();
  const share = $derived(proof.filter((p) => p === 'proven').length / Math.max(1, proof.length));
  const planets = $derived(proof.slice(0, 8).map((state, i, all) => {
    const turn = -0.6 + (i * Math.PI * 2) / all.length;
    return { state, x: 23 * Math.cos(turn), y: 9.5 * Math.sin(turn) };
  }));
  const DUST = [[-10, 4, 0.9], [-3, -3, 1.2], [4, 3, 0.8], [11, -5, 1], [1, 7, 0.7], [-14, -3, 0.6]];
</script>

{#snippet some(near: boolean)}
  {#each planets as { state, x, y }, i (i)}{#if y >= 0 === near}<circle class={state} cx={x} cy={y} r={state === 'none' ? 1.9 : 2.3} />{/if}{/each}
{/snippet}

<svg viewBox="-28 -28 56 56" aria-hidden="true">
  <defs>
    <radialGradient id="{id}-glow"><stop stop-color="#ffe2a0" stop-opacity=".55" /><stop offset=".4" stop-color="#ffe2a0" stop-opacity=".16" /><stop offset="1" stop-color="#ffe2a0" stop-opacity="0" /></radialGradient>
    <radialGradient id="{id}-sun" cx=".42" cy=".38"><stop stop-color="#fffaf0" /><stop offset=".55" stop-color="#ffedc0" /><stop offset="1" stop-color="#e2be6e" /></radialGradient>
  </defs>
  {#if draft}
    <g fill="url(#{id}-glow)"><ellipse cx="-6" cy="2" rx="17" ry="10" /><ellipse cx="7" cy="-3" rx="16" ry="10" /><ellipse cx="1" cy="1" rx="11" ry="8" /></g>
    {#each DUST as [cx, cy, r], i (i)}<circle class="dust" {cx} {cy} {r} />{/each}
  {:else}
    <g transform="rotate(-14)"><ellipse class="way" rx="23" ry="9.5" />{@render some(false)}</g>
    {#if share === 1}
      <circle r="27" fill="url(#{id}-glow)" /><path class="ray" d="M0-26Q.8-1 26 0Q.8 1 0 26Q-.8 1-26 0Q-.8-1 0-26Z" /><circle r="7.5" fill="url(#{id}-sun)" />
    {:else if share}
      <circle r={13 + 9 * share} fill="url(#{id}-glow)" opacity={0.35 + 0.4 * share} /><circle r="6.5" class="ember" /><circle r="6.5" fill="url(#{id}-sun)" opacity={share * 0.75} />
    {:else}<circle class="dead" r="6.5" />{/if}
    <g transform="rotate(-14)">{@render some(true)}</g>
  {/if}
</svg>

<style>
  svg { flex: none; display: block; width: 56px; height: 56px; overflow: visible; }
  .way { fill: none; stroke: rgba(236, 232, 222, .13); stroke-width: .8; }
  .proven { fill: var(--lit); }
  .failed { fill: var(--red); }
  .none { fill: var(--bg); stroke: #8b8578; }
  .dead { fill: #24221d; stroke: #6d675b; }
  .ember { fill: #7d5d28; }
  .ray { fill: #fff3d0; opacity: .75; }
  .dust { fill: #ffe9bd; opacity: .8; }
</style>
