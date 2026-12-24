<script lang="ts">
  import { client } from '../lib/client.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import BrandMark from './BrandMark.svelte';
  import Icon from './Icon.svelte';
  import StatusWord from './StatusWord.svelte';

  /** `project` is the name people use. */
  let { project }: { project: string | null } = $props();
</script>

<header>
  <div class="brand">
    <BrandMark />
    <span class="name">Deliver</span>
    {#if project}
      <span class="slash" aria-hidden="true">/</span>
      <button class="flat switch" aria-haspopup="dialog" title="Switch project: {project}" aria-label="Switch project: {project}" onclick={() => (overlay.current = 'projects')}>
        <span class="project">{project}</span><Icon name="down" />
      </button>
    {/if}
  </div>
  <div class="side">
    {#if project}<StatusWord />{/if}
    {#if client.demoToken}<span class="demo">Demo</span>{/if}
    <button class="flat help" aria-haspopup="dialog" aria-label="Help" title="Help" onclick={() => overlay.help()}><Icon name="help" /></button>
  </div>
</header>

<style>
  header {
    grid-area: head; position: relative; display: flex; align-items: center; justify-content: space-between; gap: var(--sp2);
    min-height: calc(52px + env(safe-area-inset-top));
    padding: env(safe-area-inset-top) max(var(--pad), env(safe-area-inset-right)) 0 max(var(--pad), env(safe-area-inset-left));
    border-bottom: 1px solid var(--line); background: var(--chrome); box-shadow: var(--sheen);
    -webkit-backdrop-filter: var(--frost); backdrop-filter: var(--frost);
  }
  .brand, .side { display: flex; align-items: center; gap: var(--sp2); }
  .brand { font-size: 1rem; font-weight: 600; letter-spacing: -.02em; }
  .side { flex: none; gap: var(--sp1); }
  .name { flex: none; white-space: nowrap; }
  .slash { color: var(--quiet); font-weight: 400; }
  .switch { padding: var(--sp1); letter-spacing: 0; display: inline-flex; align-items: center; gap: var(--sp1); }
  .project { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .demo { display: none; white-space: nowrap; padding: 2px var(--sp2); border: 1px dashed var(--rim); border-radius: 5px; font-size: var(--s12); color: var(--gold); }
  .help { display: grid; place-items: center; margin-right: calc(-1 * var(--sp3)); }
  /* Very large text: the project name matters more than ours. Help moves into the bar below. */
  @container app (max-width: 18rem) { .name, .slash, :global(.app:not(.plain)) .help { display: none; } }
  @container app (min-width: 30rem) { .demo { display: inline-block; } }
  @media (max-height: 480px) and (max-width: 1023px) { header { min-height: calc(44px + env(safe-area-inset-top)); } }
  @media (min-width: 1024px) {
    :global(.app:not(.plain)) header { flex-direction: column; align-items: stretch; justify-content: flex-start; gap: var(--sp1); padding: var(--sp3); border-right: 1px solid var(--line); }
    :global(.app:not(.plain)) .brand { flex-wrap: wrap; gap: var(--sp3) var(--sp2); padding-top: var(--sp2); padding-left: var(--sp3); }
    :global(.app:not(.plain)) .slash { display: none; }
    :global(.app:not(.plain)) .switch { flex: 1 0 100%; justify-content: space-between; padding: var(--sp2) var(--sp3); margin-left: calc(-1 * var(--sp3)); max-width: none; width: calc(100% + var(--sp3)); border-color: var(--edge); background: var(--raised); }
    :global(.app:not(.plain)) .side { justify-content: space-between; padding-left: var(--sp2); }
    :global(.app:not(.plain)) .help { display: none; }
  }
</style>
