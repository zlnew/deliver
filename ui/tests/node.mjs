import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/** Two checkouts can run their tests side by side: `UI_TEST_PORT=7540 npm test` takes 7540 and 7542. */
export const PORT = Number(process.env.UI_TEST_PORT ?? 7502);
/** The build with the mock, and the build that ships. */
export const MOCK_SITE = `http://127.0.0.1:${PORT}`;
export const SHIPPED_SITE = `http://127.0.0.1:${PORT + 2}`;
export const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
/** 400 lines that look harmless. Line 2 has U+202E, which turns the reading direction around. Lines
 *  5 and 390 have U+200B, a space without width. Line 8 has the Cyrillic letter U+0430 in "payee". */
export const LOOKS_DIFFERENT = readFileSync(new URL('./fixtures/looks-different.txt', import.meta.url), 'utf8');
