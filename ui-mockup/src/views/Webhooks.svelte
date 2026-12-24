<script lang="ts">
  import ActionError from '../components/ActionError.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import Exact from '../components/Exact.svelte';
  import Facts from '../components/Facts.svelte';
  import Info from '../components/Info.svelte';
  import Key from '../components/Key.svelte';
  import QueryView from '../components/QueryView.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import Why from '../components/Why.svelte';
  import Stamp from '../components/Stamp.svelte';
  import { client } from '../lib/client.ts';
  import { connection } from '../lib/connection.svelte.ts';
  import { clock, label, plural } from '../lib/copy.ts';
  import { queries, useQuery } from '../lib/query.svelte.ts';
  import { eventsQuery, outboxQuery, webhooksQuery } from '../lib/resources.ts';
  import { aboutOf } from '../lib/facts.ts';
  import { useTitles } from '../lib/titles.svelte.ts';
  import { Submission } from '../lib/submission.svelte.ts';
  import type { OutboxRow, OutboxStatus, Webhook } from '../lib/types.ts';
  import { toasts } from '../lib/ui.svelte.ts';

  let { slug }: { slug: string } = $props();
  const STATUSES: OutboxStatus[] = ['PENDING', 'DELIVERING', 'SENT', 'DEAD'];
  const LIMIT = 10;
  const hooks = useQuery(() => webhooksQuery(slug));
  const outbox = useQuery(() => outboxQuery(slug));
  /** A message carries one entry of the history, so the history tells what it was about. */
  const titles = useTitles(() => slug);
  const events = useQuery(() => eventsQuery(slug));
  const byId = $derived(new Map((events.current?.data ?? []).map((e) => [e.event_id, e])));
  const tries = (n: number): string => (n === 0 ? 'Not tried yet' : n === 1 ? 'Tried once' : `Tried ${n} times`);
  const host = (url: string): string => URL.parse(url)?.host ?? url;
  let filter = $state<OutboxStatus | ''>('');

  type Action = 'flush' | 'retry' | 'disable';
  let dialog = $state<{ action: Action; hook: Webhook } | null>(null);
  let submission = $state.raw(new Submission());
  const TITLE: Record<Action, string> = { flush: 'Send waiting messages', retry: 'Send failed messages again', disable: 'Turn off this notification' };
  const of = (rows: OutboxRow[], hook: Webhook, status: OutboxStatus): number => rows.filter((o) => o.wh_key === hook.wh_key && o.status === status).length;

  function ask(action: Action, hook: Webhook): void {
    submission = new Submission();
    dialog = { action, hook };
  }
  async function confirm({ action, hook }: { action: Action; hook: Webhook }): Promise<void> {
    const done = await submission.send<string>(async (o) => {
      if (action === 'disable') {
        await client.api.disableWebhook(slug, hook.wh_key, { confirm: true }, o);
        return 'The notification is off. The other system no longer gets messages.';
      }
      const { queued } = await client.api.flushWebhooks(slug, { retry_dead: action === 'retry' }, o);
      return `${plural(queued, 'message')} sent.`;
    });
    if (!done) return;
    toasts.show(done);
    queries.invalidate('webhooks', 'outbox', 'events');
    dialog = null;
  }
</script>

<p class="dim lead">Deliver can tell your other systems when something happens, for example a payment system when work is finished.<Info id="webhook" /></p>
<QueryView query={hooks.current} what="notifications">
  {#snippet skeleton()}<Skeleton shape="panel" />{/snippet}
  {#snippet children(list)}
    {#each list as hook (hook.wh_key)}
      <section class="panel" aria-label="Notification to {host(hook.url)}">
        <div class="spread"><div><span class="number"><Key code={hook.wh_key} /><Info id="number" /></span><h2>Messages to {host(hook.url)}</h2></div><Stamp code={hook.enabled ? 'ON' : 'OFF'} /></div>
        <QueryView query={outbox.current} what="the messages">
          {#snippet skeleton()}<div class="reserve"><Skeleton shape="lines" count={2} /></div>{/snippet}
          {#snippet children(rows)}
            {const pending = $derived(of(rows, hook, 'PENDING'))}
            {const dead = $derived(of(rows, hook, 'DEAD'))}
            {const listed = $derived(rows.filter((o) => o.wh_key === hook.wh_key && (!filter || o.status === filter)).reverse())}
            <div class="well counts">
              {#each STATUSES as s (s)}{const n = $derived(of(rows, hook, s))}<div>{label(s)}<b class={s === 'DEAD' && n ? 'bad' : ''}>{n}</b></div>{/each}
            </div>
            <Facts rows={[
              { name: 'Sends a message for', text: hook.events.map((e) => (e === '*' ? 'Everything that happens' : label(e))).join(', ') },
              { name: 'Address it sends to', address: hook.url },
              { name: 'Signing key', text: hook.secret_ref ? 'Set. Every message is marked with it' : 'Not set', term: 'signing' },
            ]} />
            {#if !hook.enabled}<p class="dim">This notification is off. It can only be turned on again with a typed command, on the computer where Deliver runs.</p>{/if}
            <div class="details">
              <Disclosure title="Message list">
                <div class="well stack">
                  <p class="dim">Messages wait here until the other system has them.<Info id="outbox" /></p>
                  <select aria-label="Status" bind:value={filter}><option value="">Any status</option>{#each STATUSES as s (s)}<option value={s}>{label(s)}</option>{/each}</select>
                  <ul class="messages">
                    {#each listed.slice(0, LIMIT) as o (o.id)}
                      {const e = $derived(byId.get(o.event_id))}
                      <li class="message">
                        <div class="line"><strong>{e ? `${label(e.type)}: ${aboutOf(e, titles.current)}` : 'Message'}</strong><Stamp code={o.status} /></div>
                        <p class="dim">{tries(o.attempts)}{o.sent_at ? `, arrived ${clock(o.sent_at)}` : ''}.{o.last_error ? ` ${o.last_error}.` : ''}</p>
                        {#if e}<Exact what="message" caption={o.attempts ? 'The exact message sent to the receiver' : 'The exact message that will be sent to the receiver'} data={e} />{/if}
                      </li>
                    {:else}<li class="dim">No messages with this status.</li>{/each}
                  </ul>
                  {#if listed.length > LIMIT}<p class="dim">Newest {LIMIT} of {listed.length}.</p>{/if}
                </div>
              </Disclosure>
            </div>
            {#if hook.enabled}
              <div class="row rule">
                {#if dead}<button class="primary" disabled={!connection.canWrite} onclick={() => ask('retry', hook)}>Send failed again</button>{/if}
                {#if pending}<button disabled={!connection.canWrite} onclick={() => ask('flush', hook)}>Send waiting now</button>{/if}
                <button class="danger off" disabled={!connection.canWrite} onclick={() => ask('disable', hook)}>Turn off</button>
              </div>
              <Why />
            {/if}
          {/snippet}
        </QueryView>
      </section>
    {:else}
      <div class="cards"><div class="empty stack"><h2>No notifications yet</h2><p class="dim">They are added with a typed command, on the computer where Deliver runs. Then another system hears about finished work by itself.</p></div></div>
    {/each}
  {/snippet}
</QueryView>

{#if dialog}
  {const { action, hook } = $derived(dialog)}
  <Dialog title={TITLE[action]} busy={submission.busy} onclose={() => (dialog = null)}>
    <p class="well">{STATUSES.map((s) => `${label(s)} ${of(outbox.current?.data ?? [], hook, s)}`).join(' · ')}</p>
    <p>
      {action === 'disable' ? 'The other system gets no more messages, and waiting messages are dropped. You cannot turn it on again on this page.'
        : action === 'retry' ? 'Sends the failed messages again. Waiting messages go out too.' : 'Sends every waiting message now, instead of at the next try.'}
    </p>
    <ActionError {submission} />
    {#snippet footer()}
      <Why float />
      <button disabled={submission.busy} onclick={() => (dialog = null)}>{action === 'disable' ? 'Keep it on' : 'Back'}</button>
      <button class={['primary', { stop: action === 'disable' }]} disabled={submission.busy || !connection.canWrite} onclick={() => confirm({ action, hook })}>{submission.busy ? 'Working…' : TITLE[action]}</button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .counts { display: grid; grid-template-columns: repeat(auto-fit, minmax(4.25rem, 1fr)); gap: var(--sp2) 0; padding: var(--sp3) 0; text-align: center; font-size: var(--s12); color: var(--dim); }
  .counts b { display: block; color: var(--ink); font: 1.125rem/1.5 var(--mono); }
  .counts .bad { color: var(--red); }
  .details { border-top: 1px solid var(--line); }
  .number, .line { display: flex; align-items: center; }
  .line { justify-content: space-between; align-items: flex-start; gap: var(--sp2); }
  .line :global(.stamp) { flex: none; }
  .messages { display: grid; gap: var(--sp3); grid-template-columns: minmax(0, 1fr); }
  .message + .message { border-top: 1px solid var(--line); padding-top: var(--sp3); }
  .reserve { min-height: 260px; }
  .rule { padding-top: var(--sp4); }
  .off { margin-left: auto; }
</style>
