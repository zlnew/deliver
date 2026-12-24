import type {
  AttentionDetail, AttentionRow, AttentionStatus, Attestation, Decision, DeliverEvent, Doctor, Grant,
  OutboxRow, Page, Project, RefDetail, RefMeta, SpecDetail, SpecRow, SubmittedFile, TaskBundle, TaskRow, TaskState, Webhook,
} from './types.ts';

export type ErrorCode =
  | 'VALIDATION_ERROR' | 'UNAUTHORIZED' | 'CONFIRM_REQUIRED' | 'NOT_FOUND' | 'CONFLICT'
  | 'INVALID_TRANSITION' | 'ARTIFACT_HASH_MISMATCH' | 'IDEMPOTENCY_CONFLICT'
  | 'SPEC_NOT_APPROVED' | 'DEPENDENCY_UNMET' | 'INTERNAL_ERROR'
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
export interface PageOptions extends ReadOptions {
  cursor?: string | null;
  limit?: number;
}
export interface WriteOptions {
  /** One key per intent. A retry of the same intent sends the same key again. */
  idempotencyKey: string;
}

export interface ResolveBody {
  decision: Decision;
  override?: boolean;
  comment?: string;
  to_rev?: number;
  ac_keys?: string[];
  confirm: true;
}
export interface DispatchReport {
  dispatched: string[];
  blocked: { task_key: string; reason: string }[];
}

export interface EventStream {
  onOpen(): void;
  onEvent(event: DeliverEvent): void;
  onKeepalive(): void;
  /** The stream dropped. The caller decides when to reconnect. */
  onClose(error: ApiError): void;
}

/**
 * Everything the views may ask the server. One method per REST endpoint. The mock implements it
 * today; a fetch client with the same shape replaces it without touching a view.
 */
export interface Api {
  doctor(o?: ReadOptions): Promise<Doctor>;
  listProjects(o?: PageOptions): Promise<Page<Project>>;
  getProject(slug: string, o?: ReadOptions): Promise<Project>;

  listRefs(slug: string, o?: PageOptions): Promise<Page<RefMeta>>;
  getRef(slug: string, key: string, o?: ReadOptions): Promise<RefDetail>;

  listSpecs(slug: string, o?: PageOptions): Promise<Page<SpecRow>>;
  getSpec(slug: string, key: string, rev: number | null, o?: ReadOptions): Promise<SpecDetail>;
  approveSpec(slug: string, key: string, rev: number, body: { confirm: true; note?: string }, o: WriteOptions): Promise<SpecDetail & { drifted_tasks: string[] }>;

  listTasks(slug: string, o?: PageOptions & { state?: TaskState }): Promise<Page<TaskRow>>;
  getTask(slug: string, key: string, o?: ReadOptions): Promise<TaskBundle>;
  listAttestations(slug: string, key: string, o?: PageOptions): Promise<Page<Attestation>>;
  /** EXT: the content is plain text, never rendered as HTML. Null while no file was handed in. */
  getFile(slug: string, taskKey: string, o?: ReadOptions): Promise<SubmittedFile | null>;
  dispatch(slug: string, body: { task_keys: string[] }, o: WriteOptions): Promise<DispatchReport>;
  cancelTask(slug: string, key: string, body: { reason: string; confirm: true }, o: WriteOptions): Promise<{ task_key: string; state: TaskState }>;

  listAttention(slug: string, status: AttentionStatus, o?: PageOptions): Promise<Page<AttentionRow>>;
  getAttention(slug: string, key: string, o?: ReadOptions): Promise<AttentionDetail>;
  resolveAttention(slug: string, key: string, body: ResolveBody, o: WriteOptions): Promise<AttentionDetail>;

  listGrants(slug: string, o?: PageOptions): Promise<Page<Grant>>;
  verifyGrants(slug: string, o: WriteOptions): Promise<{ verified: number }>;
  listEvents(slug: string, o?: PageOptions): Promise<Page<DeliverEvent>>;
  exportMarkdown(slug: string, o?: ReadOptions): Promise<string>;

  listWebhooks(slug: string, o?: PageOptions): Promise<Page<Webhook>>;
  listOutbox(slug: string, o?: PageOptions): Promise<Page<OutboxRow>>;
  flushWebhooks(slug: string, body: { retry_dead?: boolean }, o: WriteOptions): Promise<{ queued: number }>;
  disableWebhook(slug: string, key: string, body: { confirm: true }, o: WriteOptions): Promise<Webhook>;

  /** `since: null` starts at the tail. Returns a function that closes the stream. */
  openEvents(slug: string, since: string | null, stream: EventStream): () => void;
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
