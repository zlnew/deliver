import type { Check, GrantMode, ProofState, SpecDetail, SpecRow, TaskRow } from './types.ts';

export const many = (n: number, one: string, more = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : more}`;
const hour = (d: Date): string => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** A moment in words: "at 09:12", "yesterday at 09:12" or "on 5 Dec 2026". */
export function when(iso: string): string {
  const at = new Date(iso);
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return `at ${hour(at)}`;
  now.setDate(now.getDate() - 1);
  return at.toDateString() === now.toDateString() ? `yesterday at ${hour(at)}` : `on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}
export const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** The start of a fingerprint is enough to tell two versions apart. The whole one is in the details. */
export const short = (hash: string): string => hash.slice(0, 12);

/** How something is lit, and the word for it. The word is always on the page: color alone says nothing. */
export type Light = 'proven' | 'failed' | 'none';
export const LIGHT: Record<ProofState, Light> = { PROVEN: 'proven', FAILED: 'failed', NO_PROOF: 'none' };
export const CHECK_LIGHT: Record<Check['status'], Light> = { PASSED: 'proven', FAILED: 'failed', MISSING: 'none' };

/** A plan as a star. A new draft of an approved plan does not take the light of that plan away. */
export function starOf(s: SpecRow | SpecDetail) {
  const waits = s.status === 'DRAFT';
  const { done, total } = waits && s.approved ? s.approved.proven : s.proven;
  const draft = waits && !s.approved;
  const proof: Light[] = waits ? Array.from({ length: total }, (_, i) => (i < done ? 'proven' : 'none')) : s.reqs.map((r) => LIGHT[r.proof]);
  const kind = draft ? 'nebula' : total > 0 && done === total ? 'bright' : done ? 'dim' : 'dead';
  return { draft, waits, done, total, proof, kind, failed: proof.filter((p) => p === 'failed').length } as const;
}

export const passed = (t: TaskRow): number => t.checks.filter((c) => c.status === 'PASSED').length;
/** Where a task is, in a few words. */
export function sentence(t: TaskRow): string {
  const all = t.checks.length;
  if (t.state === 'CANCELED') return 'Called off';
  if (t.state === 'REJECTED') return 'Rejected';
  if (t.state === 'DELIVERED') return passed(t) === all ? 'Landed' : 'Landed on somebody’s word';
  if (t.spec_drift_flag) return 'The plan changed';
  if (t.needs_new_work) return 'You asked for a new version';
  if (!t.artifact_hash) return 'Not launched yet';
  if (t.state === 'NEEDS_ATTENTION') return 'Needs your eyes';
  const bad = t.checks.filter((c) => c.status === 'FAILED').length;
  return bad ? `${bad} of ${many(all, 'check')} failed` : `${passed(t)} of ${many(all, 'check')} passed`;
}
/** Why a check has no result yet. */
export const missing = (t: TaskRow, c: Check): string =>
  t.needs_new_work ? 'You asked for a new version. It has not come in yet'
    : !t.artifact_hash ? 'Not launched yet, so there is nothing to look at'
      : c.kind === 'PROOF' ? 'No proof for this launch yet'
        : t.state === 'NEEDS_ATTENTION' ? 'Only your yes is missing' : 'Only your own eyes count here. You are asked when all the rest has passed';
/** For when nobody knows who it was. Landed.svelte says the name. */
export const LANDED: Record<GrantMode, string> = { AUTO: 'Landed with proof', HUMAN_APPROVED: 'Landed with proof and a yes', HUMAN_OVERRIDE: 'Landed on somebody’s word, without proof' };

/** What somebody searches for: every word has to be somewhere in the texts. */
export function finds(find: string): (...texts: string[]) => boolean {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  return (...texts) => {
    const all = texts.join('\n').toLowerCase();
    return words.every((w) => all.includes(w));
  };
}
