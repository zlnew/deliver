<script lang="ts">
  /** The six laws. What breaks one of them is changed, not the law. */
  const LAWS: [string, string][] = [
    ['Everything begins in the dark', 'Nothing looks finished at the start.'],
    ['A word gives no light', 'When an agent says “done”, nothing here gets brighter.'],
    ['Light gathers', 'Each proof makes the star brighter. The last one makes it a nova.'],
    ['All light is old', 'You always see how it was when the light left. So a page tells you when it is old.'],
    ['The past can not be changed', 'What crossed the horizon stays as it happened. For you too.'],
    ['NovaLit has no light of its own', 'It does no work and makes no proof. It only watches the sky.'],
  ];
</script>

<ol>{#each LAWS as [law, means], i (law)}<li style:--lit={(i + 1) / LAWS.length}><i></i><b>{law}</b><span>{means}</span></li>{/each}</ol>

<style>
  ol { display: grid; gap: 22px 48px; }
  li { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 2px 18px; align-content: start; align-items: baseline; }
  b { font-size: 1.0625rem; font-weight: 560; }
  span { grid-column: 2; color: var(--dim); line-height: 1.45; }
  /* From the first law to the last it gets lighter. */
  i { align-self: center; width: 9px; height: 9px; border-radius: 50%; background: color-mix(in srgb, #fff3d0 calc(var(--lit) * 100%), #26241f); box-shadow: 0 0 calc(18px * var(--lit)) calc(4px * var(--lit)) rgba(255, 226, 160, calc(.6 * var(--lit))); }
  @media (min-width: 680px) { ol { grid-template-columns: 1fr 1fr; } }
</style>
