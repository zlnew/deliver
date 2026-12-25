<script lang="ts">
  import Answer from '../components/Answer.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Load from '../components/Load.svelte';
  import Marked from '../components/Marked.svelte';
  import Page from '../components/Page.svelte';
  import Rows from '../components/Rows.svelte';
  import StarMap from '../components/StarMap.svelte';
  import type { Thing } from '../components/StarMap.svelte';
  import { useAct } from '../lib/act.svelte.ts';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { outboxQuery, webhooksQuery } from '../lib/resources.ts';
  import { href } from '../lib/router.svelte.ts';
  import type { OutboxRow, Webhook } from '../lib/types.ts';
  import { focusTitle } from '../lib/ui.svelte.ts';
  import { many, upper, when } from '../lib/words.ts';

  let { slug }: { slug: string } = $props();
  const hooks = useQuery(() => webhooksQuery(slug));
  let withSent = $state(false);
  const open = useQuery(() => outboxQuery(slug, ['DEAD', 'PENDING', 'DELIVERING']));
  const sent = useQuery(() => (withSent ? outboxQuery(slug, ['SENT']) : null));
  // Nothing tells the page that a pulse arrived. While one is on its way it looks again.
  const waits = $derived(open.current?.data?.some((p) => p.status !== 'DEAD') ?? false);
  $effect(() => {
    if (!waits || connection.status !== 'Live') return undefined;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void open.current?.refresh();
      void sent.current?.refresh();
    }, 5000);
    return () => clearInterval(timer);
  });

  const of = $derived.by(() => {
    const map = new Map<string, OutboxRow[]>();
    for (const p of [...(open.current?.data ?? []), ...(sent.current?.data ?? [])]) map.set(p.wh_key, [...(map.get(p.wh_key) ?? []), p]);
    for (const rows of map.values()) rows.sort((a, b) => Number(b.status === 'DEAD') - Number(a.status === 'DEAD') || b.created_at.localeCompare(a.created_at));
    return map;
  });
  const lostOf = (h: Webhook): number => of.get(h.wh_key)?.filter((p) => p.status === 'DEAD').length ?? 0;
  /** Of beacons that still listen. Nothing goes to one that is off. */
  const lost = $derived((hooks.current?.data ?? []).filter((h) => h.enabled).reduce((n, h) => n + lostOf(h), 0));

  /** The beacons of the map. All about them is in the list. */
  const things = $derived((hooks.current?.data ?? []).map((h): Thing => {
    const n = lostOf(h);
    return { body: { key: h.wh_key, kind: 'beacon', light: !h.enabled ? 'none' : n ? 'failed' : 'proven' }, title: host(h.url), text: !h.enabled ? 'Silent' : n ? `${many(n, 'pulse')} lost` : 'Listening' };
  }));

  const EVENTS = [['task.delivered', 'a mission landed'], ['attention.opened', 'something needs your eyes'], ['spec.drafted', 'somebody wrote a plan'], ['*', 'everything that happens']] as const;
  const HEARS = new Map<string, string>(EVENTS);
  const WHAT: Record<string, string> = { 'task.delivered': 'Landed', 'attention.opened': 'Needs your eyes', 'spec.drafted': 'A plan was written' };
  const STATE = { SENT: ['proven', 'Arrived'], PENDING: ['none', 'On its way'], DELIVERING: ['none', 'On its way'], DEAD: ['failed', 'Lost'] } as const;
  const about = (p: OutboxRow): string => `${p.status === 'DEAD' ? `after ${p.attempts} tries` : p.attempts && p.status !== 'SENT' ? `${p.attempts} tries so far, the next one ${when(p.next_attempt_at)}` : when(p.sent_at ?? p.created_at)}`;
  function host(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  const act = useAct();
  let turning = $state<Webhook | null>(null);
  const again = (): Promise<boolean> => act.run((o) => client.api.flushWebhooks(slug, { retry_dead: true }, o), ({ queued }) => (queued ? `${many(queued, 'pulse')} on the way again.` : 'Nothing was lost any more.'));
  async function off(): Promise<void> {
    const hook = turning!;
    if (await act.run((o) => client.api.disableWebhook(slug, hook.wh_key, { confirm: true }, o), () => 'Silent now.')) isOff();
    else if (!act.unknown) turning = null;
  }
  function isOff(): void {
    turning = null;
    void focusTitle();
  }

  const add = useAct();
  let url = $state('');
  let secret = $state('');
  let events = $state<string[]>(['task.delivered']);
  let wrong = $state<{ url?: string; secret?: string; events?: string }>({});
  const id = $props.id();
  function checkUrl(): string {
    let to: URL;
    try {
      to = new URL(url.trim());
    } catch {
      return 'Write the whole address, beginning with https://';
    }
    return to.protocol !== 'https:' ? 'The address has to begin with https://' : /[?#]/.test(url) || to.username || to.password ? 'The address can not have a ? or a #, and no name or password.' : '';
  }
  async function submit(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const address = checkUrl();
    const name = /^[A-Za-z_][A-Za-z0-9_]*$/.test(secret.trim()) ? '' : 'Write the name of the variable, such as HOOK_SECRET. Never the secret itself.';
    wrong = { ...(address ? { url: address } : {}), ...(name ? { secret: name } : {}), ...(events.length ? {} : { events: 'Choose at least one.' }) };
    if (address || name || !events.length) {
      form.querySelectorAll<HTMLElement>(address ? '[name=url]' : name ? '[name=secret]' : '[type=checkbox]')[0]?.focus();
      return;
    }
    const body = { url: url.trim(), events: events.includes('*') ? ['*'] : [...events], secret_ref: `env:${secret.trim()}` };
    if (await add.run((o) => client.api.addWebhook(slug, body, o), () => 'A new beacon. The next pulse goes there too.')) added();
  }
  function added(): void {
    url = secret = '';
    events = ['task.delivered'];
    void focusTitle();
  }
  const shown = $derived([...(hooks.current?.data ?? [])].sort((a, b) => Number(b.enabled) - Number(a.enabled)));
</script>

<Page title="Beacons" lead="When something lands, Deliver sends a pulse to your other tools. A beacon is a webhook. What they do with it is up to them." hole={!things.length}>
  <Load of={[hooks.current, open.current]}>
    {#if things.length}<StarMap name="{slug}/beacons" {things} pulses middle={{ title: 'The event horizon', text: 'Each landing sends a pulse' }} />{/if}
    {#if lost}<div class="lost"><p><b class="bad">{many(lost, 'pulse')} got lost.</b> They can be sent again, to every beacon that is on.</p><button class="primary" disabled={!act.ready} onclick={again}>{act.busy ? 'Sending…' : 'Send the lost ones again'}</button></div>{/if}
    {#if !turning}<Answer {act} />{/if}
    <Rows rows={shown} id={(h) => h.wh_key} first={10} look="beacons">
      {#snippet row(h)}
        {const dead = $derived(lostOf(h))}
        {const pulses = $derived(of.get(h.wh_key) ?? [])}
        {const light = $derived(!h.enabled ? 'none' : dead ? 'failed' : 'proven')}
        <div class="head"><i class={['ball', light]}></i><h2><Marked text={host(h.url)} /></h2><span class={['st', light]}>{!h.enabled ? 'Silent' : dead ? `${many(dead, 'pulse')} lost` : pulses.some((p) => p.status !== 'SENT') ? 'A pulse is on its way' : 'Listening'}</span></div>
        <dl class="facts">
          <div><dt>Listens for</dt><dd>{upper(h.events.map((e) => HEARS.get(e) ?? e).join(', or '))}</dd></div>
          <div><dt>Where the pulse goes</dt><dd class="mono"><Marked text={h.url} /></dd></div>
          <div><dt>How it knows the pulse is real</dt><dd>Signed with the secret in <span class="mono"><Marked text={h.secret_ref.replace(/^env:/, '')} /></span></dd></div>
        </dl>
        {#if pulses.length}
          <h3>Pulses <span class="count">{pulses.length.toLocaleString()}</span></h3>
          <Rows rows={pulses} id={(p) => p.id} first={4} look="pulses">
            {#snippet row(p)}
              {const [ball, word] = $derived(STATE[p.status])}
              <i class={['ball', ball]}></i><span class="what"><b>{WHAT[p.event_type] ?? p.event_type}{#if p.task_key}: <a class="link" href={href(slug, 'task', p.task_key)}><Marked text={p.task_title ?? p.task_key} /></a>{/if}</b><small>{word} {about(p)}{#if p.last_error && p.status !== 'SENT'}. <Marked text={p.last_error} />{/if}</small></span>
            {/snippet}
          </Rows>
        {:else if h.enabled && withSent}<p class="dim">No pulse yet.</p>{/if}
        {#if h.enabled}<button class="flat stop off" disabled={!act.ready} onclick={() => (turning = h)} aria-label="Turn off {host(h.url)}">Turn off</button>{:else}<p class="dim">Turned off for good. Add a new beacon to be heard there again.</p>{/if}
      {/snippet}
    </Rows>
    {#if hooks.current!.data!.length}
      {#if sent.current?.error}<p class="bad" role="alert">What arrived did not load. <button onclick={() => sent.current?.refresh()}>Try again</button></p>{/if}
      <button aria-pressed={withSent} onclick={() => (withSent = !withSent)}>{withSent ? 'Hide what arrived' : 'Show what arrived too'}</button>
    {/if}
    <section class="add"><h2>{hooks.current!.data!.length ? 'Another beacon' : 'It is quiet out here'}</h2>
      {#if !hooks.current!.data!.length}<p class="dim">Deliver tells nobody yet. Add the first beacon:</p>{/if}
      <form onsubmit={submit} novalidate>
        <div><label for="{id}-url">Address</label><input id="{id}-url" name="url" type="url" autocomplete="off" placeholder="https://your-tool.example/hook" bind:value={url} readonly={add.busy || add.unknown} aria-invalid={!!wrong.url} aria-describedby={wrong.url ? `${id}-url-wrong` : undefined} />{#if wrong.url}<p class="bad" id="{id}-url-wrong" role="alert">{wrong.url}</p>{/if}</div>
        <fieldset disabled={add.busy || add.unknown}><legend>Send a pulse when</legend>
          {#each EVENTS as [event, name] (event)}<label class="tick"><input type="checkbox" value={event} bind:group={events} />{upper(name)}</label>{/each}
          {#if wrong.events}<p class="bad" role="alert">{wrong.events}</p>{/if}</fieldset>
        <div><label for="{id}-secret">Name of the variable with the secret</label><input id="{id}-secret" name="secret" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="HOOK_SECRET" bind:value={secret} readonly={add.busy || add.unknown} aria-invalid={!!wrong.secret} aria-describedby="{id}-secret-help" />
          <small id="{id}-secret-help">{#if wrong.secret}<span class="bad" role="alert">{wrong.secret}</span>{:else}Each pulse is signed with it. Set it where Deliver runs. The secret itself never comes here.{/if}</small></div>
        <Answer act={add} onsent={added} />
        <div class="acts"><button class="primary" disabled={!add.ready}>{add.busy ? 'Adding…' : 'Add this beacon'}</button></div>
      </form>
    </section>
  </Load>
</Page>

{#if turning}
  <Dialog title="Turn off this beacon?" busy={act.busy} onclose={() => (turning = null)}>
    <p>No more pulses go to <Marked text={turning.url} />, and waiting ones are dropped. It can not be turned on again. You would add a new one.</p>
    <Answer {act} onsent={isOff} />
    <div class="acts"><button class="stop" disabled={!act.ready} onclick={off}>{act.busy ? 'Turning off…' : 'Turn it off for good'}</button><button class="flat" disabled={act.busy} onclick={() => (turning = null)}>Keep it</button></div>
  </Dialog>
{/if}

<style>
  .lost { display: grid; gap: 12px; justify-items: start; margin-top: 28px; }
  :global(.beacons) { margin-top: 28px; }
  :global(.beacons > li:not(.more)) { padding: 24px 0; border-top: 1px solid var(--hair); }
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; margin-bottom: 16px; }
  .head h2 { flex: 0 1 auto; font-size: 1.25rem; overflow-wrap: anywhere; }
  h3 { margin: 22px 0 4px; font-size: 1rem; font-weight: 560; }
  :global(.pulses li:not(.more)) { display: flex; align-items: center; gap: 14px; padding: 8px 0; }
  .off { margin: 14px 0 0 -12px; }
  .add { margin-top: 28px; padding-top: 24px; border-top: 1px solid var(--hair); }
  form { display: grid; gap: 20px; max-width: 34rem; margin-top: 16px; }
  form label:not(.tick), legend { display: block; margin-bottom: 6px; padding: 0; font-weight: 540; }
  fieldset { margin: 0; padding: 0; border: 0; }
  .tick { display: flex; align-items: center; gap: 12px; min-height: 44px; }
  .tick input { width: 20px; height: 20px; margin: 0; accent-color: var(--gold); }
  form small { display: block; margin-top: 6px; }
  @media (min-width: 900px) { .facts { grid-template-columns: repeat(3, 1fr); gap: 12px 40px; } }
</style>
