import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import type { TransitionConfig } from 'svelte/transition';

const MS = { fast: 110, base: 220 } as const;
type Speed = keyof typeof MS;
export const ms = (speed: Speed): number => (prefersReducedMotion.current ? 0 : MS[speed]);

/** A page or a message arriving. */
export function arrive(_node: Element, { y = 0 }: { y?: number } = {}): TransitionConfig {
  return { duration: ms('base'), easing: cubicOut, css: (t, u) => `opacity:${t};transform:translateY(${y * u}px)` };
}
export function leave(_node: Element): TransitionConfig {
  return { duration: ms('fast'), css: (t) => `opacity:${t}` };
}
/** Native dialog and its backdrop. `--shown` is inherited by ::backdrop. */
export function sheet(_node: Element, { out = false }: { out?: boolean } = {}): TransitionConfig {
  return {
    duration: ms(out ? 'fast' : 'base'),
    easing: cubicOut,
    css: (t, u) => `--shown:${t};opacity:${t};transform:translateY(${8 * u}px) scale(${0.985 + 0.015 * t})`,
  };
}
