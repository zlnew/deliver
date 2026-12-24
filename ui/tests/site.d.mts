export interface Site {
  url: string;
  mode: 'on' | 'gateway' | 'silent';
  missing: string | null;
  token: string | null;
  stream: 'on' | 'down' | 'unknown position';
  gate: Promise<void> | null;
  hold: Promise<void> | null;
  loseAnswer: boolean;
  work: Record<string, { name: string; tasks: string[] }>;
  log: { method: string; path: string; authorization: string | null; position: string | null; key: string | null; project: string | null }[];
  use(dir: string): Promise<void>;
  count(method: string, path: string): number;
  push(slug: string, id: string): void;
  open(): string[];
  drop(): void;
  stop(): Promise<void>;
  start(): Promise<void>;
}
export const WORK: Site['work'];
export function startSite(port: number): Promise<Site>;
export type Files = Record<string, Uint8Array>;
export type Change = (files: Files) => void;
export function release(dir: string, change: Change): Promise<string>;
export function oldRelease(dir: string): Promise<string>;
export const PAGE_ONLY: Change;
export const MANIFEST_ONLY: Change;
export const NEW_CODE: Change;
