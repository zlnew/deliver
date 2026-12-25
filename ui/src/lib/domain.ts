import type {
  Attestation, AttentionRow, Criterion, CriterionKind, Decision, GateStatus, Gates, ReasonCode, Requirement, SubmittedFile, TaskRow, TaskState,
} from './types.ts';

export const IN_FLIGHT: readonly TaskState[] = ['DISPATCHED', 'IN_PROGRESS', 'SUBMITTED', 'EVALUATING'];
export const isTerminal = (state: TaskState): boolean =>
  state === 'DELIVERED' || state === 'REJECTED' || state === 'CANCELED';

/** Queue order: drift, failed gate and high risk come before ambiguity, borderline and sign-off. */
const RANK: readonly ReasonCode[] = [
  'SPEC_DRIFT', 'TRIES_USED', 'GATE_FAILED', 'FLAG_NOT_ALLOWED', 'LOW_RISK_REQUIRED', 'AMBIGUITY_FLAGGED',
  'MISSING_EVIDENCE', 'STALE_EVIDENCE', 'EVAL_BORDERLINE', 'HUMAN_CRITERION',
];
const rank = (row: AttentionRow): number => Math.min(...row.reasons.map((r) => RANK.indexOf(r.code)));
export const byUrgency = (a: AttentionRow, b: AttentionRow): number =>
  rank(a) - rank(b) || a.attention_key.localeCompare(b.attention_key);

const WORST_FIRST: readonly GateStatus[] = ['FAIL', 'VOID', 'WAIT', 'BORDERLINE', 'SIGN', 'PASS', 'CLEAR'];

/** One status per check type. With several criteria of one type, the worst one shows. */
export function gatesOf(criteria: Criterion[], attestations: Attestation[], granted: boolean): Gates {
  const statusOf = (c: Criterion): GateStatus => {
    if (c.kind === 'HUMAN') return granted ? 'CLEAR' : 'SIGN';
    const mine = attestations.filter((a) => a.ac_key === c.ac_key);
    const active = mine.find((a) => !a.voided_at);
    if (active) return active.status;
    return mine.length ? 'VOID' : 'WAIT';
  };
  const forKind = (kind: CriterionKind): GateStatus => {
    const found = criteria.filter((c) => c.kind === kind).map(statusOf);
    return WORST_FIRST.find((s) => found.includes(s)) ?? 'NONE';
  };
  return { SPEC: forKind('SPEC'), DETERMINISTIC: forKind('DETERMINISTIC'), EVAL: forKind('EVAL'), HUMAN: forKind('HUMAN') };
}

export interface DecisionOption {
  decision: Decision;
  override: boolean;
  /** State the task moves to. */
  result: TaskState;
  /** Why this choice is not available. Empty when it is. */
  blockers: string[];
}

const RESULT: Record<Decision, TaskState> = {
  APPROVE: 'DELIVERED', REQUEST_REVISION: 'IN_PROGRESS', REJECT: 'REJECTED', REPIN_SPEC: 'DRAFT', CANCEL: 'CANCELED',
};
export const resultOf = (decision: Decision): TaskState => RESULT[decision];

/** The stored copy is not the file that was handed in. Without a copy there is nothing to compare. */
export const fileDiffers = (file: SubmittedFile | null, hash: string | null): boolean => file?.content_hash != null && file.content_hash !== hash;

interface FileNow {
  /** The whole file turned out to be another one, and no newer comparison has answered yet. */
  latched: boolean;
  /** Another file was handed in. */
  replaced: boolean;
  /** The server found that its copy is not the file that was handed in. */
  refused: boolean;
  handedIn: string | null;
  opened: SubmittedFile | null;
  now: SubmittedFile | null;
}
const another = (f: FileNow): boolean => (f.now?.content_hash ?? null) !== (f.opened?.content_hash ?? null);
/** Several can be true at once. The first one counts, from the strictest down: "changed" stops every
 *  decision, "broken" stops only approving. */
const FILE_STATES: [state: 'changed' | 'broken', when: (f: FileNow) => boolean][] = [
  ['changed', (f) => f.latched],
  ['changed', (f) => f.replaced],
  ['broken', (f) => f.refused],
  ['broken', (f) => another(f) && fileDiffers(f.now, f.handedIn)],
  ['changed', another],
];
/** What happened to the file while a decision was open. Null: it is still the same one. */
export const fileState = (f: FileNow): 'changed' | 'broken' | null => FILE_STATES.find(([, when]) => when(f))?.[0] ?? null;

/** Rules of REST §3.10. The server enforces them too; the UI uses them to explain a disabled choice. */
export function decisionOptions(reasons: ReasonCode[], task: Pick<TaskRow, 'artifact_hash' | 'claimed_by'>, differs = false): DecisionOption[] {
  const option = (decision: Decision, blockers: string[] = [], override = false): DecisionOption =>
    ({ decision, override, result: RESULT[decision], blockers });
  if (reasons.includes('SPEC_DRIFT')) return [option('REPIN_SPEC'), option('CANCEL')];

  // Nobody can approve a file that is missing, or that is not the one they see.
  const noFile = !task.artifact_hash ? ['There is no file yet.'] : differs ? ['The file shown is not the one that was handed in.'] : [];
  const unmet: [ReasonCode, string][] = [
    ['AMBIGUITY_FLAGGED', 'The question is still open.'],
    ['GATE_FAILED', 'A check failed.'],
    ['MISSING_EVIDENCE', 'A check has no result yet.'],
    ['STALE_EVIDENCE', 'A check is out of date.'],
  ];
  const strict = [...noFile, ...unmet.filter(([code]) => reasons.includes(code)).map(([, text]) => text)];
  return [
    option('APPROVE', strict),
    ...(strict.length ? [option('APPROVE', noFile, true)] : []),
    option('REQUEST_REVISION', task.claimed_by ? [] : ['Nobody has picked up this task yet.']),
    option('REJECT'),
    option('CANCEL'),
  ];
}

/** "2 of 3 checks passed" counts only the kinds of check this task needs. */
export function progress(gates: Gates): { passed: number; needed: number } {
  const needed = Object.values(gates).filter((g) => g !== 'NONE');
  return { passed: needed.filter((g) => g === 'PASS' || g === 'CLEAR').length, needed: needed.length };
}

export type Lineage = 'ORIGINAL' | 'UNCHANGED' | 'MODIFIED' | 'REMOVED';
export interface LineageRow {
  req: Requirement;
  change: Lineage;
}
/** Compares two revisions by lineage id, never by display key (schema §6). */
export function diffRequirements(current: Requirement[], previous: Requirement[] | null): LineageRow[] {
  if (!previous) return current.map((req) => ({ req, change: 'ORIGINAL' }));
  const before = new Map(previous.map((req) => [req.lineage_id, req]));
  const rows: LineageRow[] = current.map((req) => {
    const old = before.get(req.lineage_id);
    return { req, change: !old ? 'ORIGINAL' : old.content_hash === req.content_hash ? 'UNCHANGED' : 'MODIFIED' };
  });
  const kept = new Set(current.map((req) => req.lineage_id));
  return [...rows, ...previous.filter((r) => !kept.has(r.lineage_id)).map((req): LineageRow => ({ req, change: 'REMOVED' }))];
}

/** Every word must match somewhere. */
export function matches(query: string, ...fields: (string | null | undefined)[]): boolean {
  const text = fields.join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export function criterionText(c: Criterion): string {
  if (c.threshold === null) return c.description;
  const band = c.borderline_min === null ? '' : ` A person decides about ${c.borderline_min.toFixed(2)} to ${c.threshold.toFixed(2)}.`;
  return `${c.description}. Passes with a score above ${c.threshold.toFixed(2)} out of 1.${band}`;
}
