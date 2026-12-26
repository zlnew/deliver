import { prefersReducedMotion } from 'svelte/motion';
import type { TransitionConfig } from 'svelte/transition';

const MS = { fast: 90, base: 160 } as const;
type Speed = keyof typeof MS;
export const ms = (speed: Speed): number => (prefersReducedMotion.current ? 0 : MS[speed]);

/** The only way that anything comes: it gets light. Nothing slides, grows or turns, so nothing can stutter. */
export function arrive(_node: Element): TransitionConfig {
  return { duration: ms('base'), css: (t) => `opacity:${t}` };
}
export function leave(_node: Element): TransitionConfig {
  return { duration: ms('fast'), css: (t) => `opacity:${t}` };
}
/** Native dialog and its backdrop. `--shown` is inherited by ::backdrop. */
export function sheet(_node: Element, { out = false }: { out?: boolean } = {}): TransitionConfig {
  return { duration: ms(out ? 'fast' : 'base'), css: (t) => `--shown:${t};opacity:${t}` };
}
