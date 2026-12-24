import type { Browser, Page } from '@playwright/test';

export type Action = (page: Page) => Promise<unknown>;
/** [file name, screen, state, hash, options, action] */
export type Shot = [name: string, screen: string, state: string, hash: string, options?: Record<string, unknown>, action?: Action];
export type Size = [width: number, height: number, mode?: 'text200'];
export const SHOTS: Shot[];
export const NEW: Set<string>;
export const JOBS: [Shot, Size][];
export function pictureName(shot: Shot, size: Size): string;
export function openShot(browser: Browser, origin: string, shot: Shot, size: Size, onError: (message: string) => void, how?: { still?: boolean }): Promise<Page>;
export function redraw(page: Page): Promise<void>;
export const PLACE: { timezoneId: string; locale: string };
