<script lang="ts">
  import { useQuery } from '../lib/query.svelte.ts';
  import { lightQuery } from '../lib/resources.ts';
  import type { Check } from '../lib/types.ts';
  import { upper, when } from '../lib/words.ts';
  import Dialog from './Dialog.svelte';
  import Load from './Load.svelte';
  import Marked from './Marked.svelte';
  import Place from './Place.svelte';
  /** The light itself: what somebody saw, kept as it came. Text is only text, and a picture is only a picture.
   *  It is asked for when this window opens, and not before. */
  let { slug, check: c, hash, onclose }: { slug: string; check: Check; hash: string | null; onclose: () => void } = $props();
  const r = $derived(c.result!);
  const query = useQuery(() => (r.light ? lightQuery(slug, r.att_key) : null));
  const seen = $derived(query.current?.data);
  const lit = $derived(c.status === 'PASSED');
</script>

<Dialog title={!r.light ? 'No light was kept' : lit ? 'The light' : 'The shadow'} sky {onclose}>
  <p class="asked"><Marked text={c.description} /></p>
  {#if r.light}
    <Load of={[query.current]}>
      {#if seen && 'text' in seen}
        <!-- It can scroll in both ways, so the keyboard has to reach it. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0" role="group" aria-label="What was seen"><Marked text={seen.text} /></pre>
      {:else if seen}<img src={seen.picture} alt="What was seen. {r.summary ?? 'No words came with it.'}" />{/if}
    </Load>
  {:else}<p class="none"><b>Only words.</b> There is nothing to see.</p>{/if}
  {#if r.summary}<p class="said"><Marked text={r.summary} /></p>{/if}
  <dl class="facts">
    <div><dt>Seen by</dt><dd><Marked text={r.attestor} />{#if r.by_worker}, <b>the same name that did the work</b>{/if}</dd></div>
    <div><dt>It left</dt><dd>{upper(when(r.created_at))}</dd></div>
    {#if hash}<div><dt>From launch</dt><dd class="mono">{hash}</dd></div>{/if}
    {#if r.uri}<div><dt>Where it came from</dt><dd><Place uri={r.uri} /></dd></div>{/if}
  </dl>
  <button onclick={onclose}>Turn back</button>
</Dialog>

<style>
  .asked { font-size: 1.125rem; }
  pre { max-height: min(56vh, 34rem); overflow: auto; margin: 22px 0 18px; padding: 14px 18px; border: 0; border-left: 1px solid var(--gold); border-radius: 0; background: linear-gradient(90deg, #14130f, transparent); font: .875rem/1.65 var(--mono); white-space: pre; tab-size: 2; color: var(--ink); }
  @media (max-width: 679px) { pre { font-size: .75rem; padding-inline: 14px; } }
  img { display: block; max-width: 100%; max-height: 60vh; margin: 22px 0 18px; border-radius: 14px; box-shadow: 0 0 60px rgba(255, 226, 160, .12); }
  .none { margin: 22px 0 18px; font-size: 1.125rem; }
  .none b, .facts b { color: var(--ink); }
  .facts { margin: 22px 0 26px; }
</style>
