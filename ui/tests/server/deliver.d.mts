export interface Deliver {
  base: string;
  token: string;
  call<T = Record<string, unknown>>(method: string, path: string, body?: object): Promise<T>;
  /** Changes the stored copy of a file in the database of the test. */
  breakCopy(slug: string, taskKey: string, content: string): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
}
export function serverHas(part: string): boolean;
export function sha256(text: string): string;
export function startDeliver(port: number): Promise<Deliver>;
/** The first `count` free ports of the eight from `from` on. */
export function freePorts(from: number, count: number): Promise<number[]>;
export const serve: unknown;
export function startSite(port: number, base: string, tools: { serve: unknown; pagePort?: number }): Promise<{ url: string; close(): void }>;
