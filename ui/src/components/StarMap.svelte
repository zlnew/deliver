<script lang="ts" module>
  import type { Body } from '../lib/map.ts';

  /** One thing on the map, and the words about it. */
  export interface Thing {
    body: Body;
    title: string;
    text: string;
    /** The page that it opens. */
    to?: string;
  }
  /** Time that somebody stopped stays stopped on the next page. */
  const time = $state({ still: false });
</script>

<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion';
  import { MIDDLE, SMALL } from '../lib/hole.ts';
  import type { SkyMap, Spot } from '../lib/map.ts';
  import { many } from '../lib/words.ts';
  import Icon from './Icon.svelte';
  import Marked from './Marked.svelte';

  /** The picture over the lists. All on it is also in them. The code that draws comes after the page,
   *  and when it does not come there is no map. */
  let { name, things, middle, fell = [], pulses = false, summary, rest }: {
    /** The map keeps its places under this name. */ name: string; /** The first ones are the most important. */ things: Thing[]; middle: Omit<Thing, 'body'>;
    /** The stars inside the hole. */ fell?: string[]; pulses?: boolean; /** The whole map in words. */ summary?: string; /** Where the things are that have no place here. */ rest?: string;
  } = $props();

  let canvas = $state.raw<HTMLCanvasElement>();
  let width = $state(0);
  let map = $state.raw<SkyMap | null>(null);
  let failed = $state(false);
  let spot = $state.raw<Spot | null>(null);
  let finger = $state(false);

  const small = $derived(width < SMALL);
  const shown = $derived.by(() => {
    let calls = small ? 3 : 4;
    return things.slice(0, small ? 14 : 36).map((t) => (t.body.kind !== 'beacon' && t.body.calls && calls-- <= 0 ? { ...t, body: { ...t.body, calls: false } } : t));
  });
  const more = $derived(things.length - shown.length);
  /** What can be opened: for a mouse, a finger, and the keyboard. */
  const links = $derived([...shown.map((t) => ({ ...t, key: t.body.key })), { ...middle, key: MIDDLE }].flatMap((t) => (t.to ? [{ ...t, to: t.to }] : [])));
  const said = $derived(!spot ? null : spot.key === MIDDLE ? middle : shown.find((t) => t.body.key === spot!.key) ?? null);

  $effect(() => {
    let gone = false;
    let made: SkyMap | null = null;
    const [on, at] = [canvas!, name];
    import('../lib/map.ts').then(({ startMap }) => {
      if (gone) return;
      made = startMap(on, at, (next) => (spot = next), (key) => {
        const to = links.find((l) => l.key === key)?.to;
        if (to) location.hash = to;
      });
      map = made;
    }).catch(() => (failed = true));
    return () => {
      gone = true;
      made?.stop();
      map = null;
      spot = null;
    };
  });
  $effect(() => map?.hold({ still: time.still, calm: prefersReducedMotion.current }));
  $effect(() => map?.show({ bodies: shown.map((t) => t.body), fell: new Set(fell), inside: fell.length, pulses }));

  // The words stand under what they are about, and never outside the map.
  let tip = $state<HTMLElement>();
  let place = $state({ x: 0, y: 0 });
  $effect(() => {
    if (!tip || !spot || !said) return;
    const half = tip.offsetWidth / 2 + 8;
    const high = tip.offsetHeight;
    place = { x: Math.max(half, Math.min(width - half, spot.x)), y: spot.y + 20 + high > canvas!.clientHeight ? Math.max(0, spot.y - high - 18) : spot.y + 20 };
  });

  // The keyboard: one stop for all of it. The arrow keys go from star to star.
  let list = $state<HTMLElement>();
  let last = $state<string | null>(null);
  let focused = $state<string | null>(null);
  const stop = $derived(links.some((l) => l.key === last) ? last : links[0]?.key);
  const goTo = (i: number): void => list?.querySelectorAll('a')[Math.max(0, Math.min(links.length - 1, i))]?.focus({ preventScroll: true });
  function keydown(e: KeyboardEvent): void {
    const at = links.findIndex((l) => l.key === focused);
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: links.length }[e.key];
    if (to === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    goTo(to);
  }
  $effect(() => map?.focus(focused));
  // A star that has the focus can fall in. Then the focus goes where it went, before its link is gone.
  $effect.pre(() => {
    if (focused && !links.some((l) => l.key === focused)) list?.querySelector<HTMLElement>('li:last-child a')?.focus({ preventScroll: true });
  });
  const lights = (e: Event): void => map?.light(e.target instanceof Element ? (e.target.closest<HTMLElement>('[data-plan]')?.dataset['plan'] ?? null) : null);
</script>

<svelte:document onpointerover={lights} onfocusin={lights} onpointerdown={(e) => (finger = e.pointerType === 'touch')} />

{#if !failed}
  <div class={['map', { low: pulses }]}>
    <div class="space" bind:clientWidth={width}>
      <canvas bind:this={canvas} aria-hidden="true"></canvas>
      {#if said}<p class="tip" aria-hidden="true" bind:this={tip} style:left="{place.x}px" style:top="{place.y}px"><b><Marked text={said.title} /></b><span>{said.text}</span>{#if finger && said.to && !focused}<span>Press again to open</span>{/if}</p>{/if}
      {#if map && links.length}
        <div role="group" aria-label="{summary} The arrow keys go from star to star.">
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <ul bind:this={list} onkeydown={keydown}>
            {#each links as l (l.key)}<li><a href={l.to} tabindex={l.key === stop ? 0 : -1} onfocus={() => (focused = last = l.key)} onblur={() => (focused = null)}><Marked text={l.title} />, {l.text}</a></li>{/each}
          </ul>
        </div>
      {/if}
    </div>
    <div class="under">
      {#if more && rest}<a class="gold" href={rest}>{many(more, 'more star')}</a>{/if}
      {#if map && !prefersReducedMotion.current}<button class="flat" onclick={() => (time.still = !time.still)} aria-label={time.still ? 'Let time run' : 'Stop time'}><Icon name={time.still ? 'run' : 'stop'} size={18} /></button>{/if}
    </div>
  </div>
{/if}

<style>
  /* As wide as the window, also when the text around it is not. */
  .space { position: relative; left: 50%; translate: -50%; width: 100vw; max-width: 1360px; height: 300px; margin-top: -8px; user-select: none; -webkit-user-select: none; }
  .low .space { height: 230px; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: pan-y; }
  .tip { position: absolute; z-index: 1; translate: -50%; display: grid; gap: 1px; width: max-content; max-width: min(300px, calc(100% - 16px)); padding: 9px 16px; border-radius: 16px; background: rgba(30, 28, 23, .95); box-shadow: 0 0 0 1px var(--hair); color: var(--dim); font-size: .875rem; line-height: 1.35; text-align: center; pointer-events: none; }
  .tip b { color: var(--ink); font-size: .9375rem; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  /* Only for the keyboard and for screen readers. The picture shows which one it is. */
  li a { position: absolute; left: calc(50% - 22px); top: calc(50% - 22px); width: 44px; height: 44px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .under { display: flex; flex-wrap: wrap; align-items: center; gap: 0 16px; min-height: 44px; }
  .under a { order: 9; flex: 1 0 100%; padding: 2px 0 10px; font-size: .9375rem; }
  .under button { margin-left: auto; margin-right: -12px; width: 44px; min-height: 44px; padding: 0; }
  @media (min-width: 900px) {
    .space { height: 440px; margin-top: -28px; }
    .low .space { height: 330px; }
    .under a { order: 0; flex: none; padding: 10px 0; }
  }
</style>
