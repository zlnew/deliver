<script lang="ts">
  /** Shapes with the same height as the real thing, so nothing moves when the data arrives. */
  type Shape = 'rows' | 'panel' | 'detail' | 'tiles' | 'lines' | 'cards';
  let { shape, count = 5 }: { shape: Shape; count?: number } = $props();
</script>

{#snippet bar(width: string, height = '10px')}<i style:width style:height></i>{/snippet}

{#if shape === 'rows'}
  <div class="cards rows">
    {#each { length: count } as _, i (i)}
      <div class="item">
        <span class="spread">{@render bar(`${52 - (i % 3) * 8}%`, '12px')}{@render bar('72px', '20px')}</span>
        <span class="spread">{@render bar('60px', '9px')}{@render bar('76px', '3px')}</span>
      </div>
    {/each}
  </div>
{:else if shape === 'panel'}
  <div class="panel">{@render bar('30%')}{@render bar('55%', '18px')}{@render bar('100%', '44px')}</div>
{:else if shape === 'cards'}
  <div class="pair">
    {#each { length: count } as _, i (i)}<div class="panel receipt">{@render bar('45%')}{@render bar('65%', '16px')}{@render bar('100%', '44px')}</div>{/each}
  </div>
{:else if shape === 'tiles'}
  <div class="tiles">{#each { length: 4 } as _, i (i)}<div class="well tile">{@render bar('60%')}{@render bar('28px', '24px')}</div>{/each}</div>
{:else if shape === 'detail'}
  <div class="well lines">{#each { length: 6 } as _, i (i)}<div>{@render bar(`${34 + ((i * 7) % 20)}%`, '11px')}</div>{/each}</div>
{:else}
  <div class="stack">{#each { length: count } as _, i (i)}{@render bar(`${88 - ((i * 13) % 40)}%`, '12px')}{/each}</div>
{/if}

<style>
  i { display: block; border-radius: 4px; background: rgba(242, 236, 222, .085); animation: breathe 1.6s ease-in-out infinite alternate; }
  @keyframes breathe { from { opacity: 1; } to { opacity: .5; } }
  .item { display: grid; gap: var(--sp2); align-content: center; min-height: 4.7125rem; padding: var(--sp3) var(--sp4); border-bottom: 1px solid var(--line); }
  .item:last-child { border-bottom: 0; }
  .tiles { display: grid; gap: var(--sp3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr)); }
  .tile { display: grid; gap: var(--sp3); align-content: center; min-height: 5.831rem; padding: var(--sp4); }
  .lines { padding-block: 0; }
  .lines > div { display: grid; align-items: center; min-height: 45px; border-bottom: 1px solid var(--line); }
  .lines > div:last-child { border-bottom: 0; }
  .receipt { min-height: 11.625rem; }
  @media (min-width: 768px) {
    .rows { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: var(--sp4); }
    .tiles { gap: var(--sp4); }
  }
  @media (min-width: 1024px) { .rows { grid-template-columns: minmax(0, 1fr); } }
</style>
