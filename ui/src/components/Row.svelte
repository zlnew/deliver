<script lang="ts">
  import type { Gates } from '../lib/types.ts';
  import GateStrip from './GateStrip.svelte';
  import Key from './Key.svelte';
  import Stamp from './Stamp.svelte';

  let { href, id, taskKey, title, code, badge, gates, selected = false, onintent }: {
    href: string;
    /** Focus returns to this row when its detail closes. */
    id: string;
    taskKey: string;
    title: string;
    code: string;
    badge?: string;
    /** Null when the server does not say. Then the row has no strip. */
    gates: Gates | null;
    selected?: boolean;
    /** The pointer is on the row: a good moment to load its detail. */
    onintent?: () => void;
  } = $props();
</script>

<a {href} class={{ selected }} data-row={id} aria-current={selected ? 'true' : undefined} onpointerenter={onintent} onpointerdown={onintent}>
  <span class="line"><strong>{title}</strong><Stamp {code} text={badge} /></span>
  <span class="line"><Key code={taskKey} />{#if gates}<GateStrip {gates} micro />{/if}</span>
</a>

<style>
  a { display: grid; gap: var(--sp2); padding: var(--sp3); transition: background-color var(--t-fast), box-shadow var(--t-base); }
  @media (hover: hover) { a:hover { background: var(--raised); } }
  .selected, .selected:hover { background: var(--wash); box-shadow: inset 2px 0 var(--gold); }
  .line { display: flex; align-items: center; justify-content: space-between; gap: var(--sp2); }
  /* The stamp drops to its own line before a title word would have to break. */
  .line:first-child { flex-wrap: wrap; }
  strong { flex: 1 1 5.5em; }
  .line:last-child { flex-wrap: wrap; }
  @container app (max-width: 23rem) { .line :global(.key .n) { display: none; } }
  .line :global(.stamp) { flex: 0 1 auto; max-width: 60%; }
</style>
