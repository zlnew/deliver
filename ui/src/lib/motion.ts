import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import type { TransitionConfig } from 'svelte/transition';

/** Same values as --t-fast, --t-base and --t-slow in styles/tokens.css. */
const MS = { fast: 110, base: 180, slow: 240 } as const;
export type Speed = keyof typeof MS;
export const ms = (speed: Speed): number => (prefersReducedMotion.current ? 0 : MS[speed]);

/** A page arriving. `x` for list to detail, `y` for a new section. */
export function arrive(_node: Element, { x = 0, y = 0, speed = 'base' }: { x?: number; y?: number; speed?: Speed } = {}): TransitionConfig {
  return {
    duration: ms(speed),
    easing: cubicOut,
    css: (t, u) => `opacity:${t};transform:translate(${x * u}px,${y * u}px)`,
  };
}
/** A page leaving. Shorter than arriving, so the new page is never kept waiting. */
export function leave(_node: Element, { x = 0 }: { x?: number } = {}): TransitionConfig {
  return { duration: ms('fast'), css: (t, u) => `opacity:${t};transform:translateX(${x * u}px)` };
}
/** Content replacing its skeleton. Starts part-visible so the swap does not blink. */
export function settle(_node: Element): TransitionConfig {
  return { duration: ms('base'), easing: cubicOut, css: (t) => `opacity:${0.35 + 0.65 * t}` };
}
/** Native dialog and its backdrop. `--shown` is inherited by ::backdrop. */
export function sheet(_node: Element, { out = false }: { out?: boolean } = {}): TransitionConfig {
  return {
    duration: ms(out ? 'fast' : 'base'),
    easing: cubicOut,
    css: (t, u) => `--shown:${t};opacity:${t};transform:translateY(${8 * u}px) scale(${0.985 + 0.015 * t})`,
  };
}
