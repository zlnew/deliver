<script lang="ts">
  import { prefersReducedMotion } from 'svelte/motion';
  /** Hold to say yes. A finger or a mouse has to stay for a moment, or press twice. A keyboard and a screen
   *  reader press once, because there a press is on purpose already. */
  let { of, press, hold, disabled, onyes }: {
    /** Exactly what the yes is about. When that changes, the yes begins again. */
    of: string;
    press: string;
    hold: string;
    disabled: boolean;
    onyes: () => void;
  } = $props();
  const HOLD_MS = 850;
  const ARMED_MS = 5000;
  let holding = $state(false);
  let armed = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The click that comes after a hold is not another press. */
  let swallow = false;

  function stop(): void {
    if (holding) clearTimeout(timer);
    holding = false;
  }
  function yes(): void {
    stop();
    clearTimeout(timer);
    armed = false;
    onyes();
  }
  function down(e: PointerEvent): void {
    swallow = false;
    if (prefersReducedMotion.current || e.button || disabled) return;
    clearTimeout(timer);
    holding = true;
    timer = setTimeout(() => {
      swallow = true;
      navigator.vibrate?.(12);
      yes();
    }, HOLD_MS);
  }
  function click(e: MouseEvent): void {
    if (swallow) swallow = false;
    else if (e.detail === 0 || prefersReducedMotion.current || armed) yes();
    else {
      armed = true;
      timer = setTimeout(() => (armed = false), ARMED_MS);
    }
  }
  $effect(() => {
    void [of, disabled];
    return () => {
      clearTimeout(timer);
      holding = armed = false;
    };
  });
</script>

<svelte:window onpointerup={stop} onpointercancel={stop} onblur={stop} />
<button class={['primary', { holding }]} {disabled} onpointerdown={down} onclick={click} oncontextmenu={(e) => e.preventDefault()}>
  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><circle class="go" cx="12" cy="12" r="9" pathLength="1" /><circle class="core" cx="12" cy="12" r="3" /></svg>
  <span>{armed ? 'Press again to give your light' : prefersReducedMotion.current ? press : hold}</span>
</button>

<style>
  /* The light comes from you: it is dark until you hold it. */
  button { position: relative; isolation: isolate; transition: box-shadow 850ms; border-color: rgba(227, 207, 152, .5); overflow: hidden; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: none; }
  button::before { content: ""; position: absolute; z-index: -1; inset: 0; border-radius: inherit; background: radial-gradient(circle, #846b31, #57451d); clip-path: circle(0 at 50% 50%); transition: clip-path 260ms var(--ease); }
  .holding { box-shadow: 0 0 34px 2px rgba(255, 226, 160, .28); }
  .holding::before { clip-path: circle(60% at 50% 50%); transition: clip-path 850ms linear; }
  svg { width: 22px; height: 22px; flex: none; margin-left: -6px; fill: none; stroke: rgba(236, 232, 222, .28); stroke-width: 2.5; }
  .core { fill: currentColor; stroke: none; }
  .go { stroke: currentColor; stroke-linecap: round; stroke-dasharray: 1; stroke-dashoffset: 1; opacity: 0; transform: rotate(-90deg); transform-origin: center; transition: stroke-dashoffset 220ms, opacity 220ms; }
  .holding .go { stroke-dashoffset: 0; opacity: 1; transition: stroke-dashoffset 850ms linear; }
</style>
