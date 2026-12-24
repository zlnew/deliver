<script lang="ts">
  import type { Snippet } from 'svelte';
  let { title, open = $bindable(false), children }: { title: string | Snippet; open?: boolean; children: Snippet } = $props();
</script>

<!-- Native details, so the open state lives in the DOM node and a live update cannot close it. -->
<details bind:open>
  <summary>{#if typeof title === 'string'}{title}{:else}{@render title()}{/if}</summary>
  <div class="content">{@render children()}</div>
</details>

<style>
  details + :global(details) { border-top: 1px solid var(--line); }
  summary {
    min-height: 44px; padding: var(--sp3) 0; font-weight: 500; cursor: pointer; list-style: none; position: relative; padding-left: var(--sp4);
    transition: color var(--t-fast);
  }
  summary::-webkit-details-marker { display: none; }
  summary::before {
    content: ""; position: absolute; left: 0; top: calc(12px + .71em - 4px);
    border-left: 7px solid currentColor; border-block: 4px solid transparent; transition: rotate var(--t-base) var(--ease);
  }
  details[open] > summary { color: var(--hover); }
  details[open] > summary::before { rotate: 90deg; }
  summary:hover { color: var(--hover); }
  .content { padding: var(--sp1) 0 var(--sp3); line-height: 1.55; display: grid; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  /* Animated open and close where the browser supports it; instant elsewhere. */
  details::details-content {
    block-size: 0; overflow: clip;
    transition: block-size var(--t-base) var(--ease), content-visibility var(--t-base) allow-discrete;
  }
  details[open]::details-content { block-size: auto; }
</style>
