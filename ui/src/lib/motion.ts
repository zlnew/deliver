import { calm } from './media.svelte.ts';
import type { TransitionConfig } from 'svelte/transition';

const MS = { fast: 90, base: 160 } as const;
type Speed = keyof typeof MS;
export const ms = (speed: Speed): number => (calm.current ? 0 : MS[speed]);

/** The only way that anything comes or goes: by its light. Nothing slides, grows or turns, so nothing can stutter. */
export const fade = (_node: Element, { duration, delay = 0 }: { duration: number; delay?: number }): TransitionConfig => ({ duration, delay, css: (t) => `opacity:${t}` });
export const arrive = (node: Element): TransitionConfig => fade(node, { duration: ms('base') });
export const leave = (node: Element): TransitionConfig => fade(node, { duration: ms('fast') });
/** Native dialog and its backdrop. `--shown` is inherited by ::backdrop. */
export function sheet(_node: Element, { out = false }: { out?: boolean } = {}): TransitionConfig {
  return { duration: ms(out ? 'fast' : 'base'), css: (t) => `--shown:${t};opacity:${t}` };
}
