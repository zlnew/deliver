import type { NovaLitEvent } from '../../src/lib/types.ts';

export interface NovaLit {
  base: string;
  token: string;
  call<T = Record<string, unknown>>(method: string, path: string, body?: object): Promise<T>;
  /** Changes the stored copy of a file in the database of the test. */
  breakCopy(slug: string, taskKey: string, content: string): void;
  /** Runs a real listener. `heard` is what its own command was given. */
  listen(slug: string, name: string, events: string[]): Promise<{ heard(): NovaLitEvent[]; stop(): Promise<void> }>;
  /** Leaves a listener that does not run and lost the first event of `happen`. */
  lose(slug: string, name: string, events: string[], happen: () => Promise<unknown>): Promise<NovaLitEvent>;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
}
export function sha256(text: string): string;
export function startNovaLit(port: number): Promise<NovaLit>;
export const serve: unknown;
export function startSite(port: number, base: string, tools: { serve: unknown; pagePort?: number }): Promise<{ url: string; close(): void }>;
