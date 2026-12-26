<script lang="ts">
  import Answer from '../components/Answer.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import Vista from '../components/Vista.svelte';
  import { useAct } from '../lib/act.svelte.ts';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { listenersQuery } from '../lib/resources.ts';
  import type { Listener, Pulse } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import { many, upper, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const query = useQuery(() => listenersQuery(slug));
  const all = $derived(query.current?.data ?? []);
  const last = $derived(all.map((l) => l.heard?.at ?? '').sort().at(-1));

  // A listener makes no event when it hears one, so the page looks again by itself.
  $effect(() => {
    const again = setInterval(() => { if (connection.canWrite && !document.hidden) query.current?.follow(); }, 3000);
    return () => clearInterval(again);
  });

  /** What an event means: when it is still to come, and when it happened. */
  const EVENTS: Record<string, [string, string]> = {
    'spec.proposed': ['a nebula waits for your eyes', 'A nebula waits'], 'task.asked': ['a probe asks you something', 'A probe asks'], 'attention.opened': ['only your eyes are missing', 'Waits for your eyes'],
    'spec.approved': ['a star is born', 'A star is born'], 'spec.proven': ['a star shines in full', 'Shines in full'], 'spec.rejected': ['a nebula fades', 'Faded'], 'task.delivered': ['a probe crosses the horizon', 'Crossed the horizon'], 'task.rejected': ['a probe burns up', 'Burned up'],
  };
  const calls = (l: Listener): string => {
    const all = l.events.map((e) => EVENTS[e]?.[0] ?? e).join(', or ');
    return EVENTS[l.events[0]!] ? upper(all) : all;
  };
  const about = (p: Pulse): string => p.title ?? p.about;
  const light = (l: Listener) => (l.lost.length || l.state === 'STOPPED' ? 'failed' : l.state === 'AWAY' ? 'none' : 'proven');
  const word = (l: Listener): string => ({ LISTENING: 'Awake', TRYING: 'Calling again', AWAY: `Asleep since ${when(l.since).replace(/^at /, '')}`, STOPPED: 'It fell silent' })[l.state];
  const waits = (l: Listener): string => (!l.behind ? 'Nothing waits' : l.state === 'AWAY' ? 'Until it wakes' : l.state === 'STOPPED' ? 'Until you let it call' : 'One after the other');

  const act = useAct();
  const again = (l: Listener): Promise<boolean> => act.run((o) => client.api.callAgain(slug, l.name, o), () => (l.state === 'AWAY' ? 'It calls again when it wakes.' : 'It calls again.'));
  const forget = async (l: Listener): Promise<void> => {
    if (await act.run((o) => client.api.forgetListener(slug, l.name, o), () => 'Its light is out.')) void focusTitle();
  };
</script>

<Page title="Beacons" lead="A beacon calls out when your sky changes. It does not know who hears it.">
  {#snippet sky()}{#if query.current?.data}<Vista of="pulsar" on={all.some((l) => l.state === 'LISTENING' || l.state === 'TRYING')} sending={all.some((l) => l.state === 'TRYING')} {last} />{/if}{/snippet}
  <Load of={[query.current]}>
    <Answer {act} />
    <Rows rows={all} id={(l) => l.name} first={10} look="beacons">
      {#snippet row(l)}
        <div class="head"><i class={['ball', light(l)]}></i><h2><Marked text={l.name} /></h2><span class={['st', light(l)]}>{word(l)}{#if l.lost.length}, {many(l.lost.length, 'pulse')} lost{/if}</span></div>
        <dl class="facts">
          <div><dt>Calls when</dt><dd>{calls(l)}</dd></div>
          <div><dt>Last pulse</dt><dd>{#if l.heard}{EVENTS[l.heard.type]?.[1] ?? l.heard.type}: <Marked text={about(l.heard)} /><br /><small>{upper(when(l.heard.at))}</small>{:else}None yet{/if}</dd></div>
          <div><dt>Still in the dark</dt><dd>{many(l.behind, 'pulse')}<br /><small>{waits(l)}</small></dd></div>
        </dl>
        {#if l.lost.length}
          <h3>Lost in the dark</h3>
          <Rows rows={l.lost} id={(p) => p.event_id} first={4} look="pulses">
            {#snippet row(p)}<i class="ball failed"></i><span class="what"><b>{EVENTS[p.type]?.[1] ?? p.type}: <Marked text={about(p)} /></b><small>{upper(when(p.at))}. It called 5 times. The last time: <Marked text={p.why} />.</small></span>{/snippet}
          </Rows>
        {/if}
        {#if l.state === 'STOPPED'}<p class="note"><b class="bad">{many(l.limit, 'pulse')} in one hour.</b> It may be answering its own echo, so it waits for you.</p>{/if}
        {#if l.lost.length || l.state === 'STOPPED' || l.state === 'AWAY'}
          <div class="acts">
            {#if l.lost.length || l.state === 'STOPPED'}<button disabled={!act.ready} onclick={() => again(l)} aria-label="Let it call again, {l.name}">Let it call again</button>{/if}
            {#if l.state === 'AWAY'}<button class="flat stop off" disabled={!act.ready} onclick={() => forget(l)} aria-label="Put it out, {l.name}">Put it out</button>{/if}
          </div>
        {/if}
      {/snippet}
    </Rows>
    {#if !all.length}<p class="calm">It is quiet out here. Your sky changes, and nobody is told.</p>{/if}
  </Load>
</Page>

<style>
  :global(.beacons) { margin-top: 28px; }
  :global(.beacons > li:not(.more)) { padding: 28px 0; }
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; margin-bottom: 16px; }
  .head h2 { flex: 0 1 auto; font-size: 1.25rem; overflow-wrap: anywhere; }
  h3 { margin: 22px 0 4px; font-size: 1rem; font-weight: 560; }
  :global(.pulses li:not(.more)) { display: flex; align-items: center; gap: 14px; padding: 8px 0; }
  .note { max-width: 62ch; margin-top: 16px; }
  .acts { margin-top: 16px; }
  .off:first-child { margin-left: -12px; }
  @media (min-width: 680px) { .facts { grid-template-columns: 1fr 1.3fr 1fr; gap: 12px 24px; } }
  @media (min-width: 900px) { .facts { column-gap: 40px; } }
</style>
