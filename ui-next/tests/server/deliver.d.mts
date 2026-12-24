export interface Deliver {
  base: string;
  token: string;
  call<T = Record<string, unknown>>(method: string, path: string, body?: object): Promise<T>;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
}
export function serverHas(part: string): boolean;
export function sha256(text: string): string;
export function startDeliver(port: number): Promise<Deliver>;
export const serve: unknown;
export function startSite(port: number, base: string, tools: { serve: unknown }): Promise<{ url: string; close(): void }>;
