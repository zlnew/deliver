import { expect, test } from '@playwright/test';
import { brief } from '../../src/lib/brief.ts';
import type { Work } from '../../src/lib/brief.ts';
import type { Check, CriterionKind, TaskRow } from '../../src/lib/types.ts';

/** One planet in one line. It never says more light than the server does. */
const task = (more: Partial<TaskRow> = {}): TaskRow => ({ state: 'OPEN', artifact_hash: 'a'.repeat(64), needs_new_work: false, spec_drift_flag: false, updated_at: '2026-12-01T00:00:00Z', ...more }) as TaskRow;
const GROUND = { artifact_hash: null };
const OVER = { state: 'DELIVERED' } as const;
const passed = (summary: string | null = 'All is equal', by_worker = false): Partial<Check> => ({ status: 'PASSED', result: { summary, by_worker, attestor: 'test script' } as Check['result'] });
const failed = (summary: string | null = 'Two are missing'): Partial<Check> => ({ status: 'FAILED', result: { summary, by_worker: false, attestor: 'test script' } as Check['result'] });
const MISSING: Partial<Check> = { status: 'MISSING', result: null };
const work = (t: Partial<TaskRow>, c: Partial<Check>): Work => ({ t: task(t), c: c as Check });
const ask = (...all: Work[]): { kind: CriterionKind; all: Work[] } => ({ kind: 'PROOF', all });
const eyes = (...all: Work[]): { kind: CriterionKind; all: Work[] } => ({ kind: 'HUMAN', all });
const line = (...args: Parameters<typeof brief>): string => { const { word, text } = brief(...args); return text ? `${word}: ${text}` : word; };

const CASES: [name: string, args: Parameters<typeof brief>, says: string][] = [
  ['one proof, and what it says', ['PROVEN', [ask(work(OVER, passed()))]], 'Lit: All is equal'],
  ['a proof without words', ['PROVEN', [ask(work(OVER, passed(null)))]], 'Lit: a signal came'],
  ['the same name did the work', ['PROVEN', [ask(work(OVER, passed('All is equal', true)))]], 'Lit: All is equal. Said by the same name that did the work.'],
  ['the same name, with a full stop of its own', ['PROVEN', [ask(work(OVER, passed('All is equal.', true)))]], 'Lit: All is equal. Said by the same name that did the work.'],
  ['the same name, without words', ['PROVEN', [ask(work(OVER, passed(null, true)))]], 'Lit: a signal came. Said by the same name that did the work.'],
  ['the same name behind one check of several is not hidden by the first', ['PROVEN', [ask(work(OVER, passed())), ask(work(OVER, passed('Fast enough', true)))]], 'Lit: Fast enough. Said by the same name that did the work.'],
  ['a yes of a person has no signal', ['PROVEN', [eyes(work(OVER, { status: 'PASSED', result: null }))]], 'Lit: somebody saw it and said yes'],
  ['lit, and its probes are not known yet', ['PROVEN', null], 'Lit'],
  ['the proof failed, with words', ['FAILED', [ask(work({}, failed()))]], 'Eclipsed: Two are missing'],
  ['the proof failed, without words', ['FAILED', [ask(work({}, failed(null)))]], 'Eclipsed: the proof failed'],
  ['one of several checks failed: that one speaks, not the good one', ['FAILED', [ask(work({}, passed())), ask(work({}, failed()))]], 'Eclipsed: Two are missing'],
  ['one of several probes failed', ['FAILED', [ask(work({}, passed()), work({}, failed()))]], 'Eclipsed: Two are missing'],
  ['an old failure of work that is over is not the reason', ['FAILED', [ask(work(OVER, failed('Old news')), work({}, failed()))]], 'Eclipsed: Two are missing'],
  ['nothing is known about the probes', ['NO_PROOF', null], 'Dark'],
  ['no probe', ['NO_PROOF', [ask()]], 'Dark: no probe is out for it'],
  ['not launched', ['NO_PROOF', [ask(work(GROUND, MISSING))]], 'Dark: the probe is still on the ground'],
  ['launched, and no result', ['NO_PROOF', [ask(work({}, MISSING))]], 'Dark: no signal yet'],
  ['a result came, but the task is not done', ['NO_PROOF', [ask(work({}, passed()))]], 'Dark: the signal arrived, but its probe is still out there'],
  ['several checks, some with a result', ['NO_PROOF', [ask(work({}, passed())), ask(work({}, MISSING)), ask()]], 'Dark: 1 of 3 signals arrived'],
  ['several probes for one check', ['NO_PROOF', [ask(work({}, passed()), work({}, MISSING), work(GROUND, MISSING))]], 'Dark: 1 of 3 signals arrived'],
  ['done before, and a new probe is out for the same check: the open one counts', ['NO_PROOF', [ask(work(OVER, passed()), work({}, MISSING))]], 'Dark: no signal yet'],
  ['waits for the owner', ['NO_PROOF', [eyes(work({ state: 'NEEDS_ATTENTION' }, MISSING))]], 'Dark: it waits for your eyes'],
  ['needs the owner later, but not now', ['NO_PROOF', [eyes(work({}, MISSING))]], 'Dark: no signal yet'],
  ['sent back: what came from the old launch is no light', ['NO_PROOF', [ask(work({ needs_new_work: true }, passed()))]], 'Dark: you asked for a new launch'],
  ['the plan changed under it', ['NO_PROOF', [ask(work({ state: 'NEEDS_ATTENTION', spec_drift_flag: true }, passed()))]], 'Dark: its star changed, and you decide where the probe goes'],
  ['accepted without proof', ['NO_PROOF', [ask(work(OVER, MISSING))]], 'Dark: its probe crossed in the dark, without this light'],
  ['accepted although the proof failed', ['NO_PROOF', [ask(work(OVER, failed()))]], 'Dark: its probe crossed in the dark, without this light'],
  ['accepted twice: only the newest counts', ['NO_PROOF', [ask(work({ ...OVER, updated_at: '2026-12-05T00:00:00Z' }, MISSING), work(OVER, passed()))]], 'Dark: its probe crossed in the dark, without this light'],
];
for (const [name, args, says] of CASES) test(`a planet in one line: ${name}`, () => { expect(line(...args)).toBe(says); });

test('the line only says "Lit" or that something failed when the server does', () => {
  // Whatever the probes look like, the word is the one of the server, and dark words promise nothing.
  for (const all of CASES.flatMap(([, [, checks]]) => (checks ? [checks] : []))) {
    expect(brief('NO_PROOF', all).word).toBe('Dark');
    expect(brief('NO_PROOF', all).text).not.toMatch(/All is equal|Fast enough|said yes|a signal came/);
    expect(brief('FAILED', all).word).toBe('Eclipsed');
    expect(brief('PROVEN', all).word).toBe('Lit');
  }
});
