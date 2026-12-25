import { displayName } from './filename.ts';
import type { CriterionKind, Decision, GateStatus, ReasonCode, VoidReason } from './types.ts';

/** Plain words for server codes. Only the exact-text viewer shows raw codes. */
const LABELS: Record<string, string> = {
  TRIES_USED: 'No tries left',
  SPEC_DRIFT: 'Spec changed', GATE_FAILED: 'Check failed', FLAG_NOT_ALLOWED: 'Flag needs approval', LOW_RISK_REQUIRED: 'High risk',
  EVAL_BORDERLINE: 'Borderline score', HUMAN_CRITERION: 'Needs sign-off', AMBIGUITY_FLAGGED: 'Question for you',
  MISSING_EVIDENCE: 'Check not done', STALE_EVIDENCE: 'Check out of date',
  AUTO: 'Approved automatically', HUMAN_APPROVED: 'Approved by you', HUMAN_OVERRIDE: 'Approved anyway',
  APPROVE: 'Approve and finish', REQUEST_REVISION: 'Ask for changes', REPIN_SPEC: 'Update to latest spec',
  REJECT: 'Reject the work', CANCEL: 'Stop this task',
  PENDING: 'Waiting', DELIVERING: 'Sending', SENT: 'Delivered', DEAD: 'Failed',
  OPEN: 'Waiting', RESOLVED: 'Decided',
  DRAFT: 'Draft', APPROVED: 'Approved', SUPERSEDED: 'Replaced',
  NEEDS_ATTENTION: 'Needs review', READY: 'Ready to start', DISPATCHED: 'Started', IN_PROGRESS: 'In progress',
  SUBMITTED: 'Handed in', EVALUATING: 'Being checked', DELIVERED: 'Completed', REJECTED: 'Rejected', CANCELED: 'Stopped',
  PASS: 'Passed', FAIL: 'Failed', BORDERLINE: 'Borderline',
  low: 'Low', medium: 'Medium', high: 'High',
  ORIGINAL: 'New', UNCHANGED: 'Same as before', MODIFIED: 'Changed', REMOVED: 'Removed',
  ON: 'On', OFF: 'Off',
  'attention.opened': 'Review requested', 'attention.updated': 'Review updated', 'attention.resolved': 'Decision recorded',
  'grant.issued': 'Receipt issued', 'task.delivered': 'Task completed', 'task.dispatched': 'Task started',
  'task.canceled': 'Task stopped', 'task.rejected': 'Task rejected', 'attestation.voided': 'Check result no longer counts',
  'spec.approved': 'Spec approved', 'spec.drift_detected': 'Spec changed for a task',
  'webhook.removed': 'Notification turned off', 'webhook.flushed': 'Messages sent',
  // Not in the design pack table: event types the audit list also has to show in plain words.
  'project.created': 'Project created', 'project.archived': 'Project archived', 'flow.saved': 'Steps saved', 'ref.added': 'Reference added',
  'step.taken': 'Step started', 'step.timeout': 'Time ran out for a step', 'step.ended': 'Step answered',
  'spec.drafted': 'Spec draft created', 'spec.updated': 'Spec draft edited',
  'task.created': 'Task created', 'task.ready': 'Task ready to start', 'task.claimed': 'Agent picked up the task',
  'task.artifact_submitted': 'File submitted', 'task.artifact_changed': 'File changed', 'task.evaluating': 'Checks running',
  'attestation.submitted': 'Check result received', 'webhook.added': 'Notification added',
};
/** An unknown code still reads as words, never as SHOUTING_CASE. */
export function label(code: string): string {
  const known = LABELS[code];
  if (known) return known;
  const words = code.replace(/[._]/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A decision that was already taken, for lists of the past. */
export const DECIDED: Record<Decision, string> = {
  APPROVE: 'Approved', REQUEST_REVISION: 'Changes asked', REPIN_SPEC: 'Spec updated', REJECT: 'Rejected', CANCEL: 'Stopped',
};

export const KIND_LABEL: Record<CriterionKind, string> = {
  SPEC: 'Follows the rules', DETERMINISTIC: 'Automatic test', EVAL: 'Quality score', HUMAN: 'Sign-off by a person',
};
export const KINDS: readonly CriterionKind[] = ['SPEC', 'DETERMINISTIC', 'EVAL', 'HUMAN'];
/** Column names of the check strip. */
export const KIND_SHORT: Record<CriterionKind, string> = { SPEC: 'Rules', DETERMINISTIC: 'Test', EVAL: 'Score', HUMAN: 'Sign-off' };
export const GATE_SHORT: Record<GateStatus, string> = {
  PASS: 'Passed', FAIL: 'Failed', BORDERLINE: 'Borderline', WAIT: 'Waiting', VOID: 'Out of date', SIGN: 'Needed', CLEAR: 'Given', NONE: 'Not needed',
};
export const GATE_LONG: Record<GateStatus, string> = {
  PASS: 'passed', FAIL: 'failed', BORDERLINE: 'close to the limit', WAIT: 'waiting for a result', VOID: 'out of date',
  SIGN: 'needed', CLEAR: 'given', NONE: 'not needed',
};
export const VOID_LABEL: Record<VoidReason, string> = {
  ARTIFACT_HASH_CHANGED: 'No longer counts: the file changed',
  SUPERSEDED: 'No longer counts: the check ran again',
  REPIN_SPEC: 'No longer counts: the spec was updated',
};
export const EXPLAIN: Record<ReasonCode, string> = {
  TRIES_USED: 'The tries for a step are used up.',
  SPEC_DRIFT: 'The rules changed after this task started, so the work may follow old rules.',
  GATE_FAILED: 'A check found a problem in the file.',
  FLAG_NOT_ALLOWED: 'Something was found that you want to know about.', LOW_RISK_REQUIRED: 'A mistake here could be costly, so a person always decides.',
  EVAL_BORDERLINE: 'The quality score is close to the limit. It is not clearly good or bad.',
  HUMAN_CRITERION: 'The spec says that a person must approve this work.',
  AMBIGUITY_FLAGGED: 'The agent stopped because something is not clear. It needs an answer from you.',
  MISSING_EVIDENCE: 'A check that has to run has no result yet.',
  STALE_EVIDENCE: 'The file changed after it was checked, so the result no longer counts.',
};
/** The usual next step. A suggestion, never a default for something that cannot be undone. */
export const NEXT_STEP: Record<ReasonCode, string> = {
  TRIES_USED: 'Request a revision to start again.',
  SPEC_DRIFT: 'Update the task to the latest spec. Stop it only if the work is no longer needed.',
  GATE_FAILED: 'Ask for changes, so the agent can fix it.',
  FLAG_NOT_ALLOWED: 'Read why the work was flagged. Approve it or request changes.', LOW_RISK_REQUIRED: 'Look at the file and the check results. Approve if they are right.',
  EVAL_BORDERLINE: 'Read the work yourself. Approve if it is good enough, or ask for changes.',
  HUMAN_CRITERION: 'Read the work. Approve if you agree with it.',
  AMBIGUITY_FLAGGED: 'Answer the question. The agent then continues.',
  MISSING_EVIDENCE: 'Wait for the result, or ask for changes to have the check run again.',
  STALE_EVIDENCE: 'Ask for changes, so the current file gets checked.',
};

export type Tone = 'gold' | 'ok' | 'bad' | 'spec' | 'dim';
const TONES: Record<string, Tone> = {
  TRIES_USED: 'bad',
  SPEC_DRIFT: 'spec', GATE_FAILED: 'bad', FLAG_NOT_ALLOWED: 'bad', LOW_RISK_REQUIRED: 'bad',
  MISSING_EVIDENCE: 'bad', STALE_EVIDENCE: 'bad', HUMAN_OVERRIDE: 'bad', REJECT: 'bad', REJECTED: 'bad',
  FAIL: 'bad', VOID: 'bad', DEAD: 'bad', REMOVED: 'bad',
  PASS: 'ok', CLEAR: 'ok', AUTO: 'ok', HUMAN_APPROVED: 'ok', APPROVE: 'ok', APPROVED: 'ok', DELIVERED: 'ok', SENT: 'ok', ON: 'ok',
  CANCEL: 'dim', UNCHANGED: 'dim', CANCELED: 'dim', SUPERSEDED: 'dim', NONE: 'dim', OFF: 'dim', REPIN_SPEC: 'spec',
};
export const tone = (code: string): Tone => TONES[code] ?? 'gold';

/** Every event type of the contract (REST §4). The server cannot say which ones a project has. */
export const EVENT_TYPES: readonly string[] = Object.keys(LABELS).filter((code) => /^[a-z]+\.[a-z_]+$/.test(code));

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** "today at 14:03", or the date as well when it was another day. */
export function clock(iso: string | number): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? `today at ${time}` : `${at.toLocaleDateString(undefined, { dateStyle: 'medium' })} at ${time}`;
}
/** `billing://artifacts/2.rs` reads as `2.rs`. The full address stays under the proof. */
export const fileName = (uri: string | null): string => (uri ? displayName(uri) : 'No file yet');
const MEDIA_NAMES: Record<string, string> = {
  'application/json': 'Data file (JSON)', 'text/typescript': 'Code file (TypeScript)', 'text/csv': 'Table as text (CSV)', 'text/markdown': 'Text document (Markdown)',
  'text/plain': 'Plain text', 'application/pdf': 'PDF', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel table',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word document',
};
export const mediaName = (type: string): string => MEDIA_NAMES[type] ?? (type.startsWith('text/') ? 'Text' : 'File');
export const fileSize = (bytes: number): string =>
  bytes < 1000 ? plural(bytes, 'byte') : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** Both ends of a long code, enough to compare two by eye. The copy button has all of it. */
export const short = (hash: string): string => (hash.length > 20 ? `${hash.slice(0, 6)} … ${hash.slice(-6)}` : hash);

const KEYS: Record<string, string> = {
  TASK: 'Task number', SPEC: 'Spec number', REQ: 'Requirement number', AC: 'Check number', ATT: 'Result number',
  ATN: 'Review number', GRT: 'Receipt number', REF: 'Reference number', WH: 'Notification number',
};
/** What a number such as TASK-002 is the number of. */
export const keyLabel = (key: string): string => KEYS[key.split('-')[0] ?? ''] ?? 'Number';
/** Puts names into a sentence from the server: “Move disputed refunds” (task number TASK-010). */
export const withNames = (text: string, titles: Map<string, string>): string =>
  text.replace(/\b[A-Z]{2,5}-\d+\b/g, (key) => {
    const kind = keyLabel(key);
    const title = titles.get(key);
    return title ? `“${title}” (${kind.toLowerCase()} ${key})` : `${kind.toLowerCase()} ${key}`;
  });
