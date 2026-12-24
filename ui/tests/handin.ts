import type { Page } from '@playwright/test';
import { LOOKS_DIFFERENT } from './node.mjs';

/** On simulated data, the agent of ATN-003 hands in this file instead of its own. */
export const handIn = (page: Page, text = LOOKS_DIFFERENT, name = 'payout-rules.txt', summary = 'I wrote the payout rules.') =>
  page.evaluate(([content, uri, said]) => {
    const { store } = window.mock;
    const p = store.project('billing');
    store.bind(p, 'TASK-003', uri!, { text: content!, media: 'text/plain', summary: said! });
    store.move(p, 'TASK-003', 'NEEDS_ATTENTION');
  }, [text, `billing://artifacts/${name}`, summary]);
