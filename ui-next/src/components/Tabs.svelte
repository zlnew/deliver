<script lang="ts">
  /** Sections of one view. They are links, so each has an address and the back button works. */
  let { label, tabs, current }: { label: string; tabs: { id: string; title: string; href: string }[]; current: string } = $props();
  const index = $derived(Math.max(0, tabs.findIndex((t) => t.id === current)));
</script>

<nav class="tabs" aria-label={label} style:--n={tabs.length} style:--i={index}>
  {#each tabs as tab (tab.id)}
    <a href={tab.href} aria-current={tab.id === current ? 'page' : undefined}>{tab.title}</a>
  {/each}
</nav>

<style>
  .tabs {
    display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); padding: var(--sp1); position: relative;
    border: 1px solid var(--line); border-radius: 12px; background: var(--glass); box-shadow: var(--sheen);
  }
  .tabs::before {
    content: ""; position: absolute; inset-block: 4px; left: 4px; width: calc((100% - 8px) / var(--n)); border-radius: 8px;
    background: var(--wash); box-shadow: inset 0 0 0 1px var(--rim);
    transform: translateX(calc(100% * var(--i))); transition: transform var(--t-slow) var(--ease);
  }
  a {
    position: relative; min-height: 44px; display: grid; place-items: center; text-align: center; padding: var(--sp2); border-radius: 8px;
    color: var(--dim); overflow-wrap: normal; transition: color var(--t-base);
  }
  a:hover { color: var(--hover); }
  a[aria-current] { color: var(--gold); }
  @container app (max-width: 23rem) { a { padding-inline: 0; } }
  /* Very large text: one under the other, instead of cutting or shrinking the words. */
  @container app (max-width: 18rem) {
    .tabs { grid-template-columns: minmax(0, 1fr); }
    .tabs::before { display: none; }
    a[aria-current] { background: var(--wash); box-shadow: inset 0 0 0 1px var(--rim); }
  }
</style>
