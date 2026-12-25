/**
 * Wire types. Names and enums follow the REST contract and the data schema.
 * Members marked with a number such as A1 come from section 6 of the contract
 * ("UI v1.1 additions"). They may be null here, because a server without that addition does not
 * send them. The client then says less; it never invents a value.
 */
export type SpecStatus = 'DRAFT' | 'APPROVED' | 'SUPERSEDED';
export type CriterionKind = 'SPEC' | 'DETERMINISTIC' | 'EVAL' | 'HUMAN';
export type Risk = 'low' | 'medium' | 'high';
export type TaskState =
  | 'DRAFT' | 'READY' | 'DISPATCHED' | 'IN_PROGRESS' | 'SUBMITTED'
  | 'EVALUATING' | 'NEEDS_ATTENTION' | 'DELIVERED' | 'REJECTED' | 'CANCELED';
export type AttestationStatus = 'PASS' | 'FAIL' | 'BORDERLINE';
export type VoidReason = 'ARTIFACT_HASH_CHANGED' | 'SUPERSEDED' | 'REPIN_SPEC';
export type ReasonCode =
  | 'FLAG_NOT_ALLOWED' | 'LOW_RISK_REQUIRED' | 'HUMAN_CRITERION' | 'GATE_FAILED' | 'EVAL_BORDERLINE'
  | 'MISSING_EVIDENCE' | 'STALE_EVIDENCE' | 'AMBIGUITY_FLAGGED' | 'SPEC_DRIFT' | 'TRIES_USED';
export type AttentionStatus = 'OPEN' | 'RESOLVED';
export type Decision = 'APPROVE' | 'REQUEST_REVISION' | 'REJECT' | 'REPIN_SPEC' | 'CANCEL';
export type GrantMode = 'AUTO' | 'HUMAN_APPROVED' | 'HUMAN_OVERRIDE';
export type Source = 'cli' | 'mcp' | 'http' | 'web' | 'system';
export type OutboxStatus = 'PENDING' | 'DELIVERING' | 'SENT' | 'DEAD';

/** One gate of the R/T/E/H strip. NONE means the task does not require that kind of check. */
export type GateStatus = AttestationStatus | 'WAIT' | 'VOID' | 'SIGN' | 'CLEAR' | 'NONE';
export type Gates = Record<CriterionKind, GateStatus>;

export interface Project {
  slug: string;
  name: string;
  description: string | null;
  archived_at: string | null;
  created_at: string;
  stats: {
    by_state: Partial<Record<TaskState, number>>;
    open_attention: number;
    latest_grants: Pick<Grant, 'grant_key' | 'task_key' | 'issued_at' | 'mode'>[];
    /** A2: the Specs badge counts drafts waiting for approval. */
    draft_specs: number | null;
  };
}

export interface RefMeta {
  ref_key: string;
  title: string;
  version: string;
  uri: string | null;
  sha256: string;
  created_by: string;
  created_at: string;
}
export interface RefDetail extends RefMeta {
  text_excerpt: string | null;
}

export interface Criterion {
  ac_key: string;
  lineage_id: string;
  kind: CriterionKind;
  description: string;
  threshold: number | null;
  borderline_min: number | null;
}
export interface Requirement {
  req_key: string;
  lineage_id: string;
  title: string;
  body: string;
  content_hash: string;
  refs: RefMeta[];
  criteria: Criterion[];
}
export interface RevisionSummary {
  rev: number;
  status: SpecStatus;
  approved_at: string | null;
}
export interface SpecRow {
  spec_key: string;
  title: string;
  created_at: string;
  /** A2: every version, oldest first. Without the addition only the version of the row itself. */
  revisions: RevisionSummary[];
}
export interface SpecDetail extends SpecRow {
  rev: number;
  status: SpecStatus;
  content: string;
  content_hash: string;
  approval_note: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_by: string;
  reqs: Requirement[];
}

export interface TaskRow {
  task_key: string;
  spec_key: string;
  rev: number;
  title: string;
  description: string;
  risk: Risk;
  state: TaskState;
  claimed_by: string | null;
  artifact_uri: string | null;
  artifact_hash: string | null;
  ambiguity_flag: boolean;
  ambiguity_note: string | null;
  spec_drift_flag: boolean;
  spec_drift_rev: number | null;
  created_at: string;
  updated_at: string;
  /** A1: the check strip of a list row. */
  gates: Gates | null;
}
export interface Attestation {
  /** What `Grant.attestation_ids` holds. */
  id: string;
  att_key: string;
  task_key: string;
  ac_key: string;
  artifact_hash: string;
  status: AttestationStatus;
  score: number | null;
  summary: string | null;
  evidence_uri: string | null;
  attestor: string;
  source: Source;
  voided_at: string | null;
  void_reason: VoidReason | null;
  created_at: string;
}
export interface StopReason {
  code: ReasonCode;
  flag?: string;
  detail: string;
  ac_key?: string;
}
export interface AttentionRow {
  attention_key: string;
  task_key: string;
  reasons: StopReason[];
  status: AttentionStatus;
  decision: Decision | null;
  comment: string | null;
  resolved_by: string | null;
  resolved_src: Source | null;
  resolved_at: string | null;
  created_at: string;
  /** A1: title and check strip of the task. Without the addition the title is the task number. */
  task_title: string;
  gates: Gates | null;
}
export interface TaskBundle extends TaskRow {
  depends_on: string[];
  criteria: Criterion[];
  /** Active only; GET .../attestations?include_voided=true returns the history too. */
  attestations: Attestation[];
  attention: AttentionRow | null;
  grant: Grant | null;
  missing_gates: string[];
}
export interface AttentionDetail extends AttentionRow {
  task: TaskBundle;
  /** Includes voided checks. */
  attestations: Attestation[];
}

/** A3: what is known about the file and the text of the stored copy. Put together by `getFile`. */
export interface SubmittedFile {
  task_key: string;
  /** The version of the file all of this is about. Compare it with the fingerprint shown beside it. */
  artifact_hash: string;
  media_type: string;
  /** Null when the server has no copy: it never sees the file itself, so it cannot know. */
  size_bytes: number | null;
  submitted_at: string | null;
  /** What the agent wrote when it handed in the file. */
  summary: string | null;
  /** The first lines of the stored copy. Null when there is no copy. */
  text: string | null;
  /** Lines of the whole copy, which may be more than `text` has. */
  lines: number | null;
  /** SHA-256 of the whole copy, computed by the server when it is read. */
  content_hash: string | null;
}
/** The whole text of a stored copy, read when somebody asks for all of it. */
export interface WholeFile {
  text: string;
  content_hash: string;
}

export interface Grant {
  grant_key: string;
  task_key: string;
  spec_key: string;
  rev: number;
  artifact_uri: string;
  artifact_hash: string;
  /** `id` of the check results, not their numbers. */
  attestation_ids: string[];
  mode: GrantMode;
  override_reasons_json: StopReason[] | null;
  approved_by: string | null;
  prev_hash: string;
  grant_hash: string;
  issued_at: string;
}

export interface DeliverEvent {
  event_id: string;
  project: string;
  type: string;
  entity_key: string;
  actor: string;
  source: Source;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface Webhook {
  wh_key: string;
  url: string;
  events: string[];
  secret_ref: string;
  enabled: boolean;
  created_at: string;
}
export interface OutboxRow {
  id: string;
  wh_key: string;
  event_id: string;
  /** A6: what the message is about. The task is null for an event that is about something else. */
  event_type: string | null;
  task_key: string | null;
  task_title: string | null;
  status: OutboxStatus;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface Doctor {
  schema_version: number;
  /** 'ok', or the list of what is wrong. */
  quick_check: string | string[];
  grant_chain_ok: boolean;
  outbox: Record<OutboxStatus, number>;
}

/** A5: what approving a draft would pause now. */
export interface SpecImpact {
  spec_key: string;
  rev: number;
  affected_tasks: { task_key: string; title: string; state: TaskState; rev: number }[];
}
/** A8: the body of a message to another system. */
export type WebhookMessage = DeliverEvent & { grant?: Grant };

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}
