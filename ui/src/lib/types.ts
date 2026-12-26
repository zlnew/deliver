/** Wire types. Names and enums follow the REST contract. */
export type SpecStatus = 'DRAFT' | 'APPROVED' | 'SUPERSEDED';
/** Somebody sends a result, or only the owner can say yes. */
export type CriterionKind = 'PROOF' | 'HUMAN';
export type TaskState = 'OPEN' | 'NEEDS_ATTENTION' | 'DELIVERED' | 'REJECTED' | 'CANCELED';
/** BORDERLINE is only in results from before. */
export type AttestationStatus = 'PASS' | 'FAIL' | 'BORDERLINE';
export type VoidReason = 'ARTIFACT_HASH_CHANGED' | 'SUPERSEDED' | 'REPIN_SPEC';
export type AttentionStatus = 'OPEN' | 'RESOLVED';
export type Decision = 'APPROVE' | 'REQUEST_REVISION' | 'REJECT' | 'REPIN_SPEC' | 'CANCEL';
export type GrantMode = 'AUTO' | 'HUMAN_APPROVED' | 'HUMAN_OVERRIDE';
export type Source = 'cli' | 'mcp' | 'http' | 'web' | 'system';
export type OutboxStatus = 'PENDING' | 'DELIVERING' | 'SENT' | 'DEAD';

/** What is known about a requirement or a check. FAILED speaks only about open tasks. */
export type ProofState = 'PROVEN' | 'FAILED' | 'NO_PROOF';
/** Counted in requirements. */
export interface Proven {
  done: number;
  total: number;
}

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
    draft_specs: number;
  };
}

export interface Criterion {
  ac_key: string;
  /** The same in every revision. The key is not. */
  lineage_id: string;
  kind: CriterionKind;
  description: string;
}
export interface SpecCriterion extends Criterion {
  proof: ProofState;
}
export interface Requirement {
  req_key: string;
  lineage_id: string;
  title: string;
  body: string;
  proof: ProofState;
  criteria: SpecCriterion[];
}
export interface RevisionSummary {
  rev: number;
  status: SpecStatus;
  approved_at: string | null;
}
interface SpecBase {
  spec_key: string;
  title: string;
  created_at: string;
  created_by: string;
  approved_at: string | null;
  rev: number;
  status: SpecStatus;
  /** Every revision, oldest first. */
  revisions: RevisionSummary[];
  proven: Proven;
  /** Only while the revision here is a draft: the approved one before it, if there is one. */
  approved?: { rev: number; proven: Proven } | null;
}
export interface SpecRow extends SpecBase {
  reqs: Pick<Requirement, 'req_key' | 'title' | 'proof'>[];
}
export interface SpecDetail extends SpecBase {
  content: string;
  content_hash: string;
  approval_note: string | null;
  approved_by: string | null;
  reqs: Requirement[];
}
/** A draft with at least one check waits for the owner. */
export interface PlanToRead {
  spec_key: string;
  title: string;
  rev: number;
  created_by: string;
  created_at: string;
}

export type Light = { kind: 'text' | 'image/png' | 'image/jpeg' | 'image/webp'; sha256: string; size_bytes: number };

/** One check of a task, about its current version only. */
export interface Check {
  ac_key: string;
  kind: CriterionKind;
  description: string;
  status: 'PASSED' | 'FAILED' | 'MISSING';
  result: {
    att_key: string;
    light: Light | null;
    attestor: string;
    /** The name that handed in the work sent this result too. */
    by_worker: boolean;
    summary: string | null;
    uri: string | null;
    created_at: string;
  } | null;
}
export interface TaskRow {
  task_key: string;
  spec_key: string;
  rev: number;
  title: string;
  description: string;
  state: TaskState;
  /** Who handed in the current version. */
  submitted_by: string | null;
  artifact_uri: string | null;
  artifact_hash: string | null;
  spec_drift_flag: boolean;
  spec_drift_rev: number | null;
  /** The owner asked for another version, and it has not come in yet. */
  needs_new_work: boolean;
  checks: Check[];
  created_at: string;
  updated_at: string;
}
export interface Attestation {
  /** What `Grant.attestation_ids` holds. */
  id: string;
  att_key: string;
  task_key: string;
  ac_key: string;
  artifact_hash: string;
  status: AttestationStatus;
  light: Light | null;
  /** Only in results from before. */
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
  /** HUMAN_CRITERION, SPEC_DRIFT, or a word from before. */
  code: string;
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
  task_title: string;
}
export interface TaskBundle extends TaskRow {
  criteria: Criterion[];
  /** Active only. */
  attestations: Attestation[];
  attention: AttentionRow | null;
  grant: Grant | null;
}
export interface AttentionDetail extends AttentionRow {
  task: TaskRow;
  /** Includes those that no longer count. */
  attestations: Attestation[];
}

/** What is known about the file and the text of the stored copy. Put together by `getFile`. */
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

export interface NovaLitEvent {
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
  event_type: string;
  /** Null for an event that is about something else. */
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

/** What approving a draft would pause now. */
export interface SpecImpact {
  spec_key: string;
  rev: number;
  affected_tasks: { task_key: string; title: string; state: TaskState; rev: number }[];
}

/** The first page of `GET attention` also has the plans that wait to be read. */
export interface AttentionPage extends Page<AttentionRow> {
  plans: PlanToRead[];
}
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}
