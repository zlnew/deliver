<script lang="ts">
  import { fly } from 'svelte/transition';
  import { ms } from '../lib/motion.ts';
  import { SCENARIOS } from './controls.svelte.ts';
  import type { Controls, Scenario, WriteFault } from './controls.svelte.ts';
  import type { Store } from './store.ts';

  /** Not part of the product. Alt+D or ?dev=1. */
  let { controls, store, currentSlug }: { controls: Controls; store: Store; currentSlug: () => string | null } = $props();
  let open = $state(new URLSearchParams(location.search).get('dev') === '1');
  let said = $state('');

  const FAULTS: Record<WriteFault, string> = {
    none: 'Next action: works', conflict: 'Next action: conflict (409)', 'lost-reply': 'Next action: saved, reply lost', 'lost-request': 'Next action: never arrives',
  };
  function run(what: string, act: (slug: string) => string | null | void): void {
    const slug = currentSlug();
    if (!slug || !store.projects.some((p) => p.slug === slug)) {
      said = 'Open a project first.';
      return;
    }
    const key = act(slug);
    said = key === null ? 'Nothing left for that event.' : `${what}${key ? `: ${key}` : ''}`;
  }
  function keydown(e: KeyboardEvent): void {
    if (e.altKey && e.code === 'KeyD') {
      e.preventDefault();
      open = !open;
    }
  }
</script>

<svelte:window onkeydown={keydown} />

{#if open}
  <aside aria-label="Mock controls" transition:fly={{ y: 12, duration: ms('base') }}>
    <div class="head"><strong>Mock controls</strong><small>Alt+D</small><button onclick={() => (open = false)}>Hide</button></div>
    <label>Scenario
      <select value={controls.scenario} onchange={(e) => controls.setScenario(e.currentTarget.value as Scenario)}>
        {#each Object.entries(SCENARIOS) as [id, name] (id)}<option value={id}>{name}</option>{/each}
      </select>
    </label>
    <label>Latency {controls.range[0]}–{controls.range[1]} ms
      <input type="range" min="0" max="3000" step="50" bind:value={controls.latency} />
    </label>
    <label class="check"><input type="checkbox" bind:checked={controls.offline} />Offline</label>
    <label class="check"><input type="checkbox" bind:checked={controls.failNext} />Fail next request (500)</label>
    <label class="check"><input type="checkbox" bind:checked={controls.next401} />Next request returns 401</label>
    <label class="check"><input type="checkbox" bind:checked={controls.requireToken} />Server asks for a token</label>
    <select aria-label="Next action" bind:value={controls.writeFault}>
      {#each Object.entries(FAULTS) as [id, name] (id)}<option value={id}>{name}</option>{/each}
    </select>
    <div class="events">
      <button onclick={() => run('Task finished', (s) => store.finishRunning(s, true))}>Event: checks pass</button>
      <button onclick={() => run('Check failed', (s) => store.finishRunning(s, false))}>Event: check fails</button>
      <button onclick={() => run('Decided by someone else', (s) => store.decideElsewhere(s))}>Event: other person decides</button>
      <button onclick={() => controls.drop()}>Cut the connection once</button>
      <button onclick={() => run('First receipt edited', (s) => store.tamper(s))}>Break receipt chain</button>
    </div>
    <p role="status">{said || 'Any token signs in. “expired” is refused.'}</p>
  </aside>
{/if}

<style>
  aside {
    position: fixed; z-index: 20; right: 8px; bottom: calc(60px + env(safe-area-inset-bottom)); width: min(300px, calc(100vw - 16px)); max-height: 70dvh; overflow: auto;
    display: grid; gap: 4px; padding: 10px 12px; border: 1px dashed #6fa8dc; border-radius: 10px; background: #10161c; color: #dbe7f2; font-size: 12px;
  }
  .head { display: flex; align-items: center; gap: 8px; }
  .head button { margin-left: auto; }
  small { color: #9db4c8; }
  label { display: grid; gap: 2px; min-height: 0; }
  .check { display: flex; min-height: 32px; }
  button, select { min-height: 32px; padding: 4px 8px; font-size: 12px; background: #1b2530; border-color: #33475a; }
  input[type=range] { min-height: 24px; padding: 0; accent-color: #6fa8dc; }
  .events { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
  p { color: #9db4c8; }
  @media (min-width: 1024px) { aside { bottom: 8px; } }
</style>
