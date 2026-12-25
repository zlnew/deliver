import { expect, test } from '@playwright/test';
import { byUrgency, decisionOptions, diffRequirements } from '../../src/lib/domain.ts';
import type { AttentionRow, ReasonCode, Requirement } from '../../src/lib/types.ts';

/** Which decisions a person can take (REST §3.10), as the review window offers them. */
const task = { artifact_hash: 'a'.repeat(64), claimed_by: 'builder' };
const offered = (reasons: ReasonCode[], of: Partial<Record<keyof typeof task, null>> = {}, differs = false) =>
  Object.fromEntries(decisionOptions(reasons, { ...task, ...of }, differs).map((o) => [o.override ? 'OVERRIDE' : o.decision, o.blockers]));

test('complete results: approving is open, and there is nothing to override', () => {
  for (const reason of ['FLAG_NOT_ALLOWED', 'LOW_RISK_REQUIRED', 'HUMAN_CRITERION', 'EVAL_BORDERLINE'] as const) {
    expect(offered([reason]), reason).toEqual({ APPROVE: [], REQUEST_REVISION: [], REJECT: [], CANCEL: [] });
  }
});

test('a failed, missing or old result and an open question close approving, each with its reason, and open the override', () => {
  for (const [reason, why] of [['GATE_FAILED', 'A check failed.'], ['MISSING_EVIDENCE', 'A check has no result yet.'], ['STALE_EVIDENCE', 'A check is out of date.'], ['AMBIGUITY_FLAGGED', 'The question is still open.']] as const) {
    expect(offered([reason]), reason).toEqual({ APPROVE: [why], OVERRIDE: [], REQUEST_REVISION: [], REJECT: [], CANCEL: [] });
  }
  expect(offered(['MISSING_EVIDENCE', 'GATE_FAILED'])['APPROVE']).toEqual(['A check failed.', 'A check has no result yet.']);
});

test('no file, or another file than the one shown: neither approving nor the override', () => {
  const none = offered(['HUMAN_CRITERION'], { artifact_hash: null });
  expect([none['APPROVE'], none['OVERRIDE']]).toEqual([['There is no file yet.'], ['There is no file yet.']]);
  const other = offered(['GATE_FAILED'], {}, true);
  expect(other['OVERRIDE']).toEqual(['The file shown is not the one that was handed in.']);
  expect(other['REQUEST_REVISION']).toEqual([]);
});

test('an older version of the spec: only update or stop, whatever else is open', () => {
  expect(offered(['SPEC_DRIFT'])).toEqual({ REPIN_SPEC: [], CANCEL: [] });
  expect(offered(['GATE_FAILED', 'SPEC_DRIFT'], { artifact_hash: null })).toEqual({ REPIN_SPEC: [], CANCEL: [] });
});

test('nobody works on it: there is nobody to ask for changes', () => {
  expect(offered(['HUMAN_CRITERION'], { claimed_by: null })['REQUEST_REVISION']).toEqual(['Nobody has picked up this task yet.']);
});

test('two versions of a spec are compared by origin, not by number', () => {
  const req = (req_key: string, lineage_id: string, content_hash: string): Requirement => ({ req_key, lineage_id, content_hash, title: lineage_id, body: '', refs: [], criteria: [] });
  const old = [req('REQ-1', 'same', 'x'), req('REQ-2', 'edited', 'x'), req('REQ-3', 'dropped', 'x')];
  const now = [req('REQ-4', 'same', 'x'), req('REQ-5', 'edited', 'y'), req('REQ-1', 'added', 'x')];
  expect(diffRequirements(now, old).map((r) => [r.req.lineage_id, r.change])).toEqual([['same', 'UNCHANGED'], ['edited', 'MODIFIED'], ['added', 'ORIGINAL'], ['dropped', 'REMOVED']]);
  expect(diffRequirements(now, null).every((r) => r.change === 'ORIGINAL')).toBe(true);
});

test('the most urgent review comes first', () => {
  const row = (attention_key: string, code: ReasonCode): AttentionRow => ({ attention_key, reasons: [{ code, detail: '' }], created_at: '2026-12-23T10:00:00.000Z' }) as unknown as AttentionRow;
  expect([row('a', 'HUMAN_CRITERION'), row('b', 'GATE_FAILED'), row('c', 'SPEC_DRIFT')].sort(byUrgency).map((r) => r.attention_key)).toEqual(['c', 'b', 'a']);
});
