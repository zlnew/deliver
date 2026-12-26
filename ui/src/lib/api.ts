import type {
  AttentionDetail, AttentionPage, AttentionStatus, Attestation, Decision, NovaLitEvent, Doctor, Grant,
  GrantMode, Listener, Page, Project, ProposalState, Shown, SpecDetail, SpecImpact, SpecRow, SpecStatus, SubmittedFile, TaskBundle, TaskRow, TaskState, WholeFile,
} from './types.ts';

export type ErrorCode =
  | 'VALIDATION_ERROR' | 'UNAUTHORIZED' | 'CONFIRM_REQUIRED' | 'NOT_FOUND' | 'CONFLICT'
  | 'INVALID_TRANSITION' | 'ARTIFACT_HASH_MISMATCH' | 'IDEMPOTENCY_CONFLICT'
  | 'SPEC_NOT_APPROVED' | 'INTERNAL_ERROR'
  /** The server could not be reached. Nothing was sent. */
  | 'NETWORK'
  /** A write was sent and no answer came back. It may or may not have been saved. */
  | 'UNKNOWN_OUTCOME';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status = 0,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ReadOptions {
  signal?: AbortSignal;
}
/** How often the text of a file may still be asked for. A review and its file are read side by side
 *  and share one: the first request, and one more after a refresh. */
export interface TextBudget {
  left: number;
}
export const textBudget = (): TextBudget => ({ left: 2 });
export interface FileOptions extends ReadOptions {
  budget?: TextBudget;
}
export interface PageOptions extends ReadOptions {
  cursor?: string | null;
  limit?: number;
}
export interface EventOptions extends PageOptions {
  order?: 'asc' | 'desc';
  /** Words that must all be found. Empty means no search. */
  q?: string;
  type?: string;
  /** Exactly this event, or none. */
  event_id?: string;
}
export interface WriteOptions {
  /** One key per intent. A retry of the same intent sends the same key again. */
  idempotencyKey: string;
}

export interface ResolveBody {
  decision: Decision;
  comment?: string;
  to_rev?: number;
  ac_keys?: string[];
  confirm: true;
}
/** What the server says after a decision. The rest is read again. */
export interface ResolveResult {
  attention_key: string;
  task_key: string;
  task_state: TaskState;
  grant_key?: string | null;
  grant_mode?: GrantMode | null;
}
export interface ApprovedSpec {
  spec_key: string;
  rev: number;
  status: SpecStatus;
  drifted_tasks: string[];
}

/** Where a stream starts: after this event id, or at the very beginning. */
export type Position = string;
export const BEGINNING: Position = '';

export interface EventStream {
  /** The start is complete: from here on nothing is missed after `position`. */
  onOpen(position: Position): void;
  onEvent(event: NovaLitEvent): void;
  onKeepalive(): void;
  /** The stream dropped. The caller decides when to reconnect. */
  onClose(error: ApiError): void;
}

/**
 * Everything the views may ask the server. One method per REST endpoint. `server.ts` implements it
 * with fetch, and the mock for development and the tests.
 */
export interface Api {
  doctor(o?: ReadOptions): Promise<Doctor>;
  listProjects(o?: PageOptions): Promise<Page<Project>>;
  getProject(slug: string, o?: ReadOptions): Promise<Project>;

  listSpecs(slug: string, o?: PageOptions): Promise<Page<SpecRow>>;
  getSpec(slug: string, key: string, rev: number | null, o?: ReadOptions): Promise<SpecDetail>;
  approveSpec(slug: string, key: string, rev: number, body: { confirm: true; note?: string }, o: WriteOptions): Promise<ApprovedSpec>;
  /** What approving this draft would pause. Only a preview: `drifted_tasks` of the approval counts. */
  getSpecImpact(slug: string, key: string, rev: number, o?: ReadOptions): Promise<SpecImpact>;

  listTasks(slug: string, o?: PageOptions & { state?: TaskState; spec_key?: string }): Promise<Page<TaskRow>>;
  getTask(slug: string, key: string, o?: ReadOptions): Promise<TaskBundle>;
  listAttestations(slug: string, key: string, o?: PageOptions): Promise<Page<Attestation>>;
  /** The content is plain text, never rendered as HTML. Null while no file was handed in. Fails with
   *  ARTIFACT_HASH_MISMATCH when the file kept changing while it was read. */
  getFile(slug: string, taskKey: string, o?: FileOptions): Promise<SubmittedFile | null>;
  /** All of the text of that version. Fails with ARTIFACT_HASH_MISMATCH when the task has another now. */
  getWholeFile(slug: string, taskKey: string, artifactHash: string, o?: ReadOptions): Promise<WholeFile>;
  /** The light of one result. Asked for only when somebody opens it. */
  getLight(slug: string, attKey: string, o?: ReadOptions): Promise<Shown>;
  cancelTask(slug: string, key: string, body: { reason: string; confirm: true }, o: WriteOptions): Promise<{ task_key: string; state: TaskState }>;

  /** Makes a task complete although something is missing or failed. */
  acceptTask(slug: string, key: string, body: { comment: string; confirm: true }, o: WriteOptions): Promise<Omit<ResolveResult, 'attention_key'>>;

  listAttention(slug: string, status: AttentionStatus, o?: PageOptions): Promise<AttentionPage>;
  getAttention(slug: string, key: string, o?: ReadOptions): Promise<AttentionDetail>;
  resolveAttention(slug: string, key: string, body: ResolveBody, o: WriteOptions): Promise<ResolveResult>;

  listGrants(slug: string, o?: PageOptions): Promise<Page<Grant>>;
  getGrant(slug: string, key: string, o?: ReadOptions): Promise<Grant>;
  verifyGrants(slug: string, o: WriteOptions): Promise<{ verified: number }>;
  listEvents(slug: string, o?: EventOptions): Promise<Page<NovaLitEvent>>;
  exportMarkdown(slug: string, o?: ReadOptions): Promise<string>;

  /** Only for a proposed plan. The words stay with it. */
  decideSpec(slug: string, key: string, rev: number, body: { decision: 'REQUEST_REVISION' | 'REJECT'; comment: string; confirm: true }, o: WriteOptions): Promise<{ state: ProposalState }>;
  answerTask(slug: string, key: string, body: { answer: string; confirm: true }, o: WriteOptions): Promise<{ task_key: string }>;
  listListeners(slug: string, o?: ReadOptions): Promise<Listener[]>;
  /** The server only notes it. The listener has the command, and calls. */
  callAgain(slug: string, name: string, o: WriteOptions): Promise<{ name: string }>;
  forgetListener(slug: string, name: string, o: WriteOptions): Promise<{ name: string }>;

  /** `since: null` starts now. Returns a function that closes the stream. */
  openEvents(slug: string, since: Position | null, stream: EventStream): () => void;
}

/** What a client needs from the app: the current token, and somewhere to report a 401. */
export interface ApiContext {
  token(): string | null;
  /** Gets the token the failed request used, so a late 401 cannot end a newer session. */
  onUnauthorized(usedToken: string | null): void;
}

/** Reads every cursor page. Client-side filters must see all rows, not only the first page. */
export async function allPages<T>(read: (o: PageOptions) => Promise<Page<T>>, signal: AbortSignal): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await read({ signal, cursor, limit: 200 });
    rows.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return rows;
}
