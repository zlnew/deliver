import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

/** What the comparison needs from Node. With `VISUAL_TAKE` it runs on the mockup and writes what it
 *  sees: the baselines. `VISUAL_SITE=mockup` compares the mockup with itself: what differs then is
 *  noise, not a difference. */
export const take = !!process.env.VISUAL_TAKE;
export const mockup = take || process.env.VISUAL_SITE === 'mockup';
export const workers = Math.max(4, Math.min(12, availableParallelism() - 2));
/** A file of the repository. */
export const text = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
