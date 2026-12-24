<script lang="ts">
  import { projectsQuery } from '../lib/resources.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { href, router } from '../lib/router.svelte.ts';
  import { overlay } from '../lib/ui.svelte.ts';
  import Dialog from './Dialog.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';

  let { slug }: { slug: string } = $props();
  const projects = useQuery(projectsQuery);
  const close = (): void => void (overlay.current = null);
  function pick(next: string): void {
    close();
    if (next !== slug) router.go(href(next, 'attention'));
  }
</script>

<Dialog title="Switch project" onclose={close}>
  <QueryView query={projects.current} what="projects" inline>
    {#snippet skeleton()}<Skeleton shape="lines" count={3} />{/snippet}
    {#snippet children(list)}
      <ul>
        {#each list as p (p.slug)}
          <li>
            <button class="flat" aria-current={p.slug === slug ? 'true' : undefined} onclick={() => pick(p.slug)}>
              <span class="what"><strong>{p.name}</strong>{#if p.description}<span class="dim">{p.description}</span>{/if}</span>
              <span class={['n', p.stats.open_attention ? 'gold' : 'dim']}>{p.stats.open_attention ? `${p.stats.open_attention} to review` : 'Nothing waiting'}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/snippet}
  </QueryView>
</Dialog>

<style>
  li + li { border-top: 1px solid var(--line); }
  li button { width: 100%; display: flex; justify-content: space-between; align-items: center; min-height: 60px; padding: var(--sp3) var(--sp4); text-align: left; border-radius: 0; }
  li button[aria-current] { background: var(--wash); box-shadow: inset 2px 0 var(--gold); }
  .what { display: grid; }
  .n { flex: none; font-size: var(--s12); }
</style>
