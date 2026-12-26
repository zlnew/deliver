import type { Check, CriterionKind, ProofState, TaskRow } from './types.ts';

/** A task, and what it says about one check of a plan. */
export interface Work { t: TaskRow; c: Check }

const over = (t: TaskRow): boolean => t.state === 'DELIVERED';
/** The work that counts for a check now, as the server counts it: all that is still open, or else the
 *  newest that landed. */
function counting(all: Work[]): Work[] {
  const open = all.filter((w) => !over(w.t));
  return open.length ? open : all.toSorted((a, b) => a.t.updated_at.localeCompare(b.t.updated_at)).slice(-1);
}
const stop = (s: string): string => (/[.!?…]$/.test(s) ? s : `${s}.`);

/** One planet in one line: how it is, and the one thing that explains it. The word is what the server
 *  says. The rest never says more light than that. `checks` is null while the probes are not known. */
export function brief(proof: ProofState, checks: { kind: CriterionKind; all: Work[] }[] | null): { word: string; text: string } {
  const works = (checks ?? []).map((k) => ({ ...k, now: counting(k.all) }));
  const all = works.flatMap((k) => k.now.map((w) => ({ ...w, kind: k.kind })));
  if (proof === 'FAILED') return { word: 'Eclipsed', text: all.find((w) => w.c.status === 'FAILED' && !over(w.t))?.c.result?.summary || 'the proof failed' };
  if (proof === 'PROVEN') {
    const signals = all.flatMap((w) => (w.c.status === 'PASSED' && w.c.result ? [w.c.result] : []));
    // What somebody said about their own work is what a reader has to know first.
    const one = signals.find((r) => r.by_worker) ?? signals[0];
    return { word: 'Lit', text: one ? (one.by_worker ? `${stop(one.summary || 'a signal came')} Said by the same name that did the work.` : one.summary || 'a signal came') : all.length ? 'somebody saw it and said yes' : '' };
  }
  const dark = (text: string): { word: string; text: string } => ({ word: 'Dark', text });
  if (!checks) return dark('');
  if (!all.length) return dark('no probe is out for it');
  // What came back from a launch that was sent back, or for a star that changed, is no light on the way.
  const here = all.filter((w) => w.c.status === 'PASSED' && !w.t.needs_new_work && (over(w.t) || !w.t.spec_drift_flag)).length;
  const total = all.length + works.filter((k) => !k.now.length).length;
  if (here === total) return dark(all.some((w) => !over(w.t)) ? 'the signal arrived, but its probe is still out there' : '');
  if (here) return dark(`${here} of ${total} signals arrived`);
  if (all.some((w) => w.t.spec_drift_flag && !over(w.t))) return dark('its star changed, and you decide where the probe goes');
  if (all.some((w) => w.kind === 'HUMAN' && w.t.state === 'NEEDS_ATTENTION')) return dark('it waits for your eyes');
  if (all.some((w) => w.t.needs_new_work && !over(w.t))) return dark('you asked for a new launch');
  if (all.every((w) => over(w.t))) return dark('its probe crossed in the dark, without this light');
  return dark(all.some((w) => w.t.artifact_hash && !over(w.t)) ? 'no signal yet' : 'the probe is still on the ground');
}
