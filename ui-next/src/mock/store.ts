import { ApiError } from '../lib/api.ts';
import type { ApprovedSpec, DispatchReport, EventOptions, ResolveBody } from '../lib/api.ts';
import { decisionOptions, gatesOf, isTerminal, resultOf } from '../lib/domain.ts';
import { KINDS, KIND_LABEL, VOID_LABEL, keyLabel, label } from '../lib/copy.ts';
import { fileFor, fingerprint, sha256 } from './files.ts';
import type { FileInput } from './files.ts';
import type {
  Attestation, AttestationStatus, AttentionDetail, AttentionRow, Criterion, DeliverEvent, Grant, GrantMode, OutboxRow, OutboxStatus,
  Project, RefDetail, RefMeta, Requirement, Risk, Source, SpecDetail, SpecImpact, SpecRow, SpecStatus, StopReason, SubmittedFile, TaskBundle, TaskRow, TaskState, VoidReason, Webhook, WebhookMessage, WholeFile,
} from '../lib/types.ts';

/** A stable 64 character stand-in for the codes of receipts and specs. It is not cryptography. The
 *  fingerprint of a submitted file is a real SHA-256 (files.ts). */
export function digest(text: string): string {
  let out = '';
  for (let lane = 0; lane < 8; lane += 1) {
    let h = 2166136261 ^ Math.imul(lane + 1, 2654435761);
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    out += ((h ^ (h >>> 13)) >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

export interface CriterionInput {
  id: string;
  kind: Criterion['kind'];
  text: string;
  threshold?: number;
  band?: number;
}
export interface RequirementInput {
  id: string;
  title: string;
  body: string;
  criteria: CriterionInput[];
  refs?: string[];
}
interface Revision {
  rev: number;
  status: SpecStatus;
  content: string;
  approval_note: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_by: string;
  reqs: Requirement[];
}
interface SpecRecord {
  spec_key: string;
  title: string;
  created_at: string;
  revisions: Revision[];
}
type TaskRecord = Omit<TaskRow, 'gates'> & { ac_keys: string[]; depends_on: string[] };
type AttentionRecord = Omit<AttentionRow, 'gates' | 'task_title'>;
type OutboxRecord = Omit<OutboxRow, 'event_type' | 'task_key' | 'task_title'>;
interface StoredFile {
  media_type: string;
  /** Null for a file without a copy: the server never sees the file itself. */
  size_bytes: number | null;
  submitted_at: string;
  summary: string;
  text: string | null;
}
/** How much of a long file the server sends. */
const PREVIEW_LINES = 200;
interface ProjectRecord {
  slug: string;
  name: string;
  description: string | null;
  created_at: string;
  counters: Record<string, number>;
  refs: RefDetail[];
  specs: SpecRecord[];
  tasks: TaskRecord[];
  /** By task number. */
  files: Record<string, StoredFile>;
  attestations: Attestation[];
  attention: AttentionRecord[];
  grants: Grant[];
  /** As webhooks send them: some carry the receipt. The history leaves that out. */
  events: WebhookMessage[];
  webhooks: Webhook[];
  outbox: OutboxRecord[];
}
export interface TaskInput {
  title: string;
  spec: string;
  rev: number;
  risk: Risk;
  /** Criterion lineage ids from that revision. */
  acs: string[];
  dependsOn?: string[];
  description?: string;
}

const conflict = (message: string, details = {}): ApiError => new ApiError('CONFLICT', message, 409, details);
const badTransition = (message: string): ApiError => new ApiError('INVALID_TRANSITION', message, 409);
export const missing = (what: string): ApiError => new ApiError('NOT_FOUND', `${/^[A-Z]+-\d+$/.test(what) ? `${keyLabel(what)} ${what}` : what} was not found.`, 404);

export interface Actor {
  name: string;
  source: Source;
}
export const YOU: Actor = { name: 'you', source: 'web' };
export const SYSTEM: Actor = { name: 'system', source: 'system' };

/** The in-memory server. Methods apply the transition rules of REST §3.10 and record events. */
export class Store {
  readonly projects: ProjectRecord[] = [];
  readonly #listeners = new Set<(event: DeliverEvent) => void>();
  #eventCounter = 0;
  /** The seed moves this forward to give history believable times. Null means real time. */
  clock: number | null = null;

  now(): string {
    return new Date(this.clock ?? Date.now()).toISOString();
  }
  subscribe(fn: (event: DeliverEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  // ---- lookup

  project(slug: string): ProjectRecord {
    return this.projects.find((p) => p.slug === slug) ?? this.#throw(missing(`Project ${slug}`));
  }
  #task(p: ProjectRecord, key: string): TaskRecord {
    return p.tasks.find((t) => t.task_key === key) ?? this.#throw(missing(key));
  }
  #spec(p: ProjectRecord, key: string): SpecRecord {
    return p.specs.find((s) => s.spec_key === key) ?? this.#throw(missing(key));
  }
  #revision(p: ProjectRecord, key: string, rev: number): Revision {
    return this.#spec(p, key).revisions.find((r) => r.rev === rev) ?? this.#throw(missing(`${key} version ${rev}`));
  }
  #throw(error: ApiError): never {
    throw error;
  }
  #next(p: ProjectRecord, prefix: string): string {
    const n = (p.counters[prefix] ?? 0) + 1;
    p.counters[prefix] = n;
    return `${prefix}-${String(n).padStart(3, '0')}`;
  }

  // ---- views of records

  viewProject(p: ProjectRecord): Project {
    const by_state: Partial<Record<TaskState, number>> = {};
    for (const t of p.tasks) by_state[t.state] = (by_state[t.state] ?? 0) + 1;
    return {
      slug: p.slug, name: p.name, description: p.description, archived_at: null, created_at: p.created_at,
      stats: {
        by_state,
        open_attention: p.attention.filter((a) => a.status === 'OPEN').length,
        latest_grants: p.grants.slice(-5).reverse(),
        draft_specs: p.specs.filter((s) => s.revisions.some((r) => r.status === 'DRAFT')).length,
      },
    };
  }
  viewRef({ text_excerpt: _excerpt, ...meta }: RefDetail): RefMeta {
    return meta;
  }
  viewSpec(s: SpecRecord): SpecRow {
    return {
      spec_key: s.spec_key, title: s.title, created_at: s.created_at,
      revisions: s.revisions.map(({ rev, status, approved_at }) => ({ rev, status, approved_at })),
    };
  }
  specDetail(slug: string, key: string, rev: number | null): SpecDetail {
    const p = this.project(slug);
    const spec = this.#spec(p, key);
    const r = this.#revision(p, key, rev ?? Math.max(...spec.revisions.map((x) => x.rev)));
    return { ...this.viewSpec(spec), ...r, content_hash: digest(r.content + r.reqs.map((q) => q.content_hash).join()) };
  }
  #criteria(p: ProjectRecord, t: TaskRecord): Criterion[] {
    const all = this.#revision(p, t.spec_key, t.rev).reqs.flatMap((r) => r.criteria);
    return all.filter((c) => t.ac_keys.includes(c.ac_key));
  }
  viewTask(p: ProjectRecord, t: TaskRecord): TaskRow {
    const { ac_keys: _acs, depends_on: _deps, ...row } = t;
    const granted = p.grants.some((g) => g.task_key === t.task_key);
    return { ...row, gates: gatesOf(this.#criteria(p, t), p.attestations.filter((a) => a.task_key === t.task_key), granted) };
  }
  viewAttention(p: ProjectRecord, a: AttentionRecord): AttentionRow {
    const task = this.#task(p, a.task_key);
    return { ...a, task_title: task.title, gates: this.viewTask(p, task).gates };
  }
  taskBundle(slug: string, key: string): TaskBundle {
    const p = this.project(slug);
    const t = this.#task(p, key);
    const criteria = this.#criteria(p, t);
    const active = p.attestations.filter((a) => a.task_key === key && !a.voided_at);
    const open = p.attention.find((a) => a.task_key === key && a.status === 'OPEN');
    return {
      ...this.viewTask(p, t), depends_on: t.depends_on, criteria, attestations: active,
      attention: open ? this.viewAttention(p, open) : null,
      grant: p.grants.find((g) => g.task_key === key) ?? null,
      missing_gates: criteria.filter((c) => c.kind !== 'HUMAN' && !active.some((a) => a.ac_key === c.ac_key)).map((c) => c.ac_key),
    };
  }
  /** The file as a person may see it. The fingerprint is computed again from the stored copy. */
  async file(slug: string, key: string): Promise<SubmittedFile | null> {
    const p = this.project(slug);
    const { artifact_hash } = this.#task(p, key);
    const f = artifact_hash ? p.files[key] : undefined;
    if (!f || !artifact_hash) return null;
    const { text, ...rest } = f;
    const about = { ...rest, artifact_hash };
    if (text === null) return { task_key: key, ...about, text, lines: null, content_hash: null };
    const lines = text.replace(/\n$/, '').split('\n');
    return {
      task_key: key, ...about, lines: lines.length, content_hash: await fingerprint(text),
      text: lines.length > PREVIEW_LINES ? `${lines.slice(0, PREVIEW_LINES).join('\n')}\n` : text,
    };
  }
  async wholeFile(slug: string, key: string, hash: string): Promise<WholeFile> {
    const p = this.project(slug);
    if (this.#task(p, key).artifact_hash !== hash) throw new ApiError('ARTIFACT_HASH_MISMATCH', 'The file is no longer the one that you see here.', 409);
    const text = p.files[key]?.text ?? this.#throw(missing(key));
    return { text, content_hash: await fingerprint(text) };
  }
  /** Changes the stored copy behind Deliver's back, so it no longer fits its fingerprint. */
  spoilFile(slug: string, key: string, from: string, to: string): void {
    const f = this.project(slug).files[key];
    if (f?.text) f.text = f.text.includes(from) ? f.text.replace(from, to) : `${f.text}${to}\n`;
  }
  attentionDetail(slug: string, key: string): AttentionDetail {
    const p = this.project(slug);
    const a = p.attention.find((x) => x.attention_key === key) ?? this.#throw(missing(key));
    return {
      ...this.viewAttention(p, a), task: this.taskBundle(slug, a.task_key),
      attestations: p.attestations.filter((x) => x.task_key === a.task_key).reverse(),
    };
  }

  /** Newest first and search, as in REST §6.4. The words the UI has for a type are not known here. */
  events(slug: string, { order = 'asc', q = '', type, event_id }: EventOptions = {}): DeliverEvent[] {
    const p = this.project(slug);
    const lower = (text: string): string => text.replace(/[A-Z]+/g, (s) => s.toLowerCase());
    const words = lower(q).split(/\s+/).filter(Boolean);
    const titles = new Map([...p.tasks.map((t) => [t.task_key, t.title]), ...p.specs.map((s) => [s.spec_key, s.title]), ...p.refs.map((r) => [r.ref_key, r.title])] as [string, string][]);
    const found = p.events.filter((e) => {
      if ((type && e.type !== type) || (event_id && e.event_id !== event_id)) return false;
      const texts = [e.event_id, e.type, e.entity_key, e.actor, e.source, e.created_at, JSON.stringify(e.payload), titles.get(e.entity_key) ?? '', titles.get(String(e.payload['task_key'])) ?? ''].map(lower);
      return words.every((w) => texts.some((t) => t.includes(w)));
    });
    return (order === 'desc' ? found.reverse() : found).map(({ grant: _sent, ...event }) => event);
  }
  viewOutbox(p: ProjectRecord, o: OutboxRecord): OutboxRow {
    const event = p.events.find((e) => e.event_id === o.event_id);
    const about = p.tasks.find((t) => t.task_key === event?.entity_key) ?? p.tasks.find((t) => t.task_key === event?.payload['task_key']);
    return { ...o, event_type: event?.type ?? null, task_key: about?.task_key ?? null, task_title: about?.title ?? null };
  }

  // ---- writes shared by the seed and the API

  emit(p: ProjectRecord, type: string, entity_key: string, payload: Record<string, unknown> = {}, actor: Actor = SYSTEM, grant?: Grant): void {
    this.#eventCounter += 1;
    const event: DeliverEvent = {
      event_id: `01KZ${String(this.#eventCounter).padStart(22, '0')}`, project: p.slug, type, entity_key,
      actor: actor.name, source: actor.source, payload, created_at: this.now(),
    };
    p.events.push(grant ? { ...event, grant } : event);
    for (const hook of p.webhooks) {
      if (hook.enabled && (hook.events.includes('*') || hook.events.includes(type))) this.queue(p, hook.wh_key, event.event_id, 'PENDING');
    }
    this.#listeners.forEach((fn) => fn(event));
  }
  queue(p: ProjectRecord, wh_key: string, event_id: string, status: OutboxStatus): void {
    const at = this.now();
    p.outbox.push({
      id: `01KY${String(p.outbox.length + 1).padStart(22, '0')}`, wh_key, event_id, status,
      attempts: { PENDING: 0, DELIVERING: 1, SENT: 1, DEAD: 6 }[status], next_attempt_at: at,
      last_error: status === 'DEAD' ? 'The other system did not answer' : null, sent_at: status === 'SENT' ? at : null, created_at: at,
    });
  }
  addProject(slug: string, name: string, description: string | null): ProjectRecord {
    const p: ProjectRecord = {
      slug, name, description, created_at: this.now(), counters: {}, refs: [], specs: [], tasks: [], files: {},
      attestations: [], attention: [], grants: [], events: [], webhooks: [], outbox: [],
    };
    this.projects.push(p);
    this.emit(p, 'project.created', slug, { name }, { name: 'sam', source: 'cli' });
    return p;
  }
  addRef(p: ProjectRecord, title: string, version: string, uri: string, text_excerpt: string): string {
    const ref_key = this.#next(p, 'REF');
    p.refs.push({ ref_key, title, version, uri, sha256: digest(uri + text_excerpt), text_excerpt, created_by: 'sam', created_at: this.now() });
    this.emit(p, 'ref.added', ref_key, { title, version }, { name: 'sam', source: 'cli' });
    return ref_key;
  }
  addSpec(p: ProjectRecord, title: string): string {
    const spec_key = this.#next(p, 'SPEC');
    p.specs.push({ spec_key, title, created_at: this.now(), revisions: [] });
    return spec_key;
  }
  addRevision(p: ProjectRecord, spec_key: string, content: string, reqs: RequirementInput[]): number {
    const spec = this.#spec(p, spec_key);
    const rev = spec.revisions.length + 1;
    spec.revisions.push({
      rev, status: 'DRAFT', content, approval_note: null, approved_by: null, approved_at: null, created_by: 'planner',
      reqs: reqs.map((r) => ({
        req_key: this.#next(p, 'REQ'), lineage_id: r.id, title: r.title, body: r.body, content_hash: digest(JSON.stringify(r)),
        refs: p.refs.filter((x) => r.refs?.includes(x.ref_key)).map((x) => this.viewRef(x)),
        criteria: r.criteria.map((c) => ({
          ac_key: this.#next(p, 'AC'), lineage_id: c.id, kind: c.kind, description: c.text,
          threshold: c.threshold ?? null, borderline_min: c.band ?? null,
        })),
      })),
    });
    this.emit(p, 'spec.drafted', spec_key, { rev }, { name: 'planner', source: 'mcp' });
    return rev;
  }
  addTask(p: ProjectRecord, input: TaskInput): string {
    const task_key = this.#next(p, 'TASK');
    const revision = this.#revision(p, input.spec, input.rev);
    const at = this.now();
    p.tasks.push({
      task_key, spec_key: input.spec, rev: input.rev, title: input.title, description: input.description ?? '', risk: input.risk,
      state: 'DRAFT', claimed_by: null, artifact_uri: null, artifact_hash: null, ambiguity_flag: false, ambiguity_note: null,
      spec_drift_flag: false, spec_drift_rev: null, created_at: at, updated_at: at, depends_on: input.dependsOn ?? [],
      ac_keys: revision.reqs.flatMap((r) => r.criteria).filter((c) => input.acs.includes(c.lineage_id)).map((c) => c.ac_key),
    });
    this.emit(p, 'task.created', task_key, { spec_key: input.spec, rev: input.rev }, { name: 'planner', source: 'mcp' });
    return task_key;
  }
  move(p: ProjectRecord, key: string, state: TaskState): TaskRecord {
    const t = this.#task(p, key);
    t.state = state;
    t.updated_at = this.now();
    return t;
  }
  /** Binds a file. A changed file outdates every active check. */
  bind(p: ProjectRecord, key: string, uri: string, file: FileInput): void {
    const t = this.#task(p, key);
    const hash = sha256(file.text ?? `${uri} ${file.size}`);
    p.files[key] = { media_type: file.media, size_bytes: file.text === null ? null : new TextEncoder().encode(file.text).length, submitted_at: this.now(), summary: file.summary, text: file.text };
    const changed = t.artifact_hash !== null && t.artifact_hash !== hash;
    if (changed) this.voidChecks(p, key, 'ARTIFACT_HASH_CHANGED');
    t.artifact_uri = uri;
    t.artifact_hash = hash;
    this.move(p, key, 'SUBMITTED');
    this.emit(p, changed ? 'task.artifact_changed' : 'task.artifact_submitted', key, { artifact_uri: uri, artifact_hash: hash, summary: file.summary }, { name: t.claimed_by ?? 'agent', source: 'mcp' });
  }
  voidChecks(p: ProjectRecord, taskKey: string, why: VoidReason, acKey?: string): void {
    for (const a of p.attestations) {
      if (a.task_key !== taskKey || a.voided_at || (acKey && a.ac_key !== acKey)) continue;
      a.voided_at = this.now();
      a.void_reason = why;
      this.emit(p, 'attestation.voided', a.att_key, { task_key: taskKey, void_reason: why });
    }
  }
  attest(p: ProjectRecord, taskKey: string, lineage: string, status: AttestationStatus, score: number | null, summary: string): void {
    const t = this.#task(p, taskKey);
    const c = this.#criteria(p, t).find((x) => x.lineage_id === lineage);
    if (!c || !t.artifact_hash) throw new Error(`Seed: cannot attest ${lineage} on ${taskKey}`);
    this.voidChecks(p, taskKey, 'SUPERSEDED', c.ac_key);
    const att_key = this.#next(p, 'ATT');
    p.attestations.push({
      id: att_key, att_key, task_key: taskKey, ac_key: c.ac_key, artifact_hash: t.artifact_hash, status, score, summary,
      evidence_uri: `evidence://${p.slug}/${att_key.toLowerCase()}.json`, attestor: c.kind === 'EVAL' ? 'judge' : 'verifier', source: 'mcp',
      voided_at: null, void_reason: null, created_at: this.now(),
    });
    this.emit(p, 'attestation.submitted', att_key, { task_key: taskKey, ac_key: c.ac_key, status }, { name: 'verifier', source: 'mcp' });
  }
  pause(p: ProjectRecord, taskKey: string, reasons: StopReason[]): string {
    this.move(p, taskKey, 'NEEDS_ATTENTION');
    const open = p.attention.find((a) => a.task_key === taskKey && a.status === 'OPEN');
    if (open) {
      const known = new Set(open.reasons.map((r) => r.code));
      open.reasons = [...reasons.filter((r) => !known.has(r.code)), ...open.reasons];
      this.emit(p, 'attention.updated', open.attention_key, { task_key: taskKey, reasons: open.reasons });
      return open.attention_key;
    }
    const attention_key = this.#next(p, 'ATN');
    p.attention.push({
      attention_key, task_key: taskKey, reasons, status: 'OPEN', decision: null, comment: null,
      resolved_by: null, resolved_src: null, resolved_at: null, created_at: this.now(),
    });
    this.emit(p, 'attention.opened', attention_key, { task_key: taskKey, reasons });
    return attention_key;
  }
  #grantHash({ grant_hash: _own, ...rest }: Grant): string {
    return digest(JSON.stringify(rest));
  }
  grant(p: ProjectRecord, taskKey: string, mode: GrantMode, reasons: StopReason[] | null, by: string | null): string {
    const t = this.move(p, taskKey, 'DELIVERED');
    if (!t.artifact_uri || !t.artifact_hash) throw badTransition('A receipt needs an attached file.');
    const grant: Grant = {
      grant_key: this.#next(p, 'GRT'), task_key: taskKey, spec_key: t.spec_key, rev: t.rev, artifact_uri: t.artifact_uri,
      artifact_hash: t.artifact_hash, attestation_ids: p.attestations.filter((a) => a.task_key === taskKey && !a.voided_at).map((a) => a.att_key),
      mode, override_reasons_json: reasons, approved_by: by, prev_hash: p.grants.at(-1)?.grant_hash ?? 'GENESIS', grant_hash: '', issued_at: this.now(),
    };
    grant.grant_hash = this.#grantHash(grant);
    p.grants.push(grant);
    const payload = { task_key: taskKey, grant_key: grant.grant_key, mode, artifact_hash: grant.artifact_hash, override_reasons_json: reasons };
    this.emit(p, 'grant.issued', grant.grant_key, payload, SYSTEM, grant);
    this.emit(p, 'task.delivered', taskKey, payload, SYSTEM, grant);
    return grant.grant_key;
  }

  // ---- API writes

  /** The tasks that approving this version pauses. */
  #affected(p: ProjectRecord, key: string, next: Revision): TaskRecord[] {
    return p.tasks.filter((t) => t.spec_key === key && t.rev !== next.rev && !isTerminal(t.state) && this.#drifts(p, t, next));
  }
  impact(slug: string, key: string, rev: number): SpecImpact {
    const p = this.project(slug);
    const next = this.#revision(p, key, rev);
    if (next.status !== 'DRAFT') throw badTransition(`Version ${rev} is no longer a draft.`);
    return { spec_key: key, rev, affected_tasks: this.#affected(p, key, next).map((t) => ({ task_key: t.task_key, title: t.title, state: t.state, rev: t.rev })) };
  }
  approveSpec(slug: string, key: string, rev: number, note: string | null, actor: Actor = YOU): ApprovedSpec {
    const p = this.project(slug);
    const next = this.#revision(p, key, rev);
    if (next.status !== 'DRAFT') throw badTransition(`Version ${rev} is no longer a draft.`);
    for (const r of this.#spec(p, key).revisions) if (r.status === 'APPROVED') r.status = 'SUPERSEDED';
    Object.assign(next, { status: 'APPROVED', approved_by: actor.name, approved_at: this.now(), approval_note: note });
    this.emit(p, 'spec.approved', key, { rev, note }, actor);

    const drifted: string[] = [];
    for (const t of this.#affected(p, key, next)) {
      drifted.push(t.task_key);
      t.spec_drift_flag = true;
      t.spec_drift_rev = rev;
      this.emit(p, 'spec.drift_detected', key, { task_key: t.task_key, rev });
      this.pause(p, t.task_key, [{ code: 'SPEC_DRIFT', detail: `This task follows version ${t.rev}. Version ${rev} is approved now.` }]);
    }
    return { spec_key: key, rev, status: 'APPROVED', drifted_tasks: drifted };
  }
  /** Compares the task's own pin with the new revision, requirement by requirement. */
  #drifts(p: ProjectRecord, t: TaskRecord, next: Revision): boolean {
    if (t.spec_drift_flag) return true;
    const pinned = this.#revision(p, t.spec_key, t.rev).reqs.filter((r) => r.criteria.some((c) => t.ac_keys.includes(c.ac_key)));
    return pinned.some((r) => next.reqs.find((n) => n.lineage_id === r.lineage_id)?.content_hash !== r.content_hash);
  }

  dispatch(slug: string, keys: string[]): DispatchReport {
    const p = this.project(slug);
    const report: DispatchReport = { dispatched: [], blocked: [] };
    for (const key of new Set(keys)) {
      const t = this.#task(p, key);
      const waiting = t.depends_on.filter((d) => this.#task(p, d).state !== 'DELIVERED');
      if (t.state !== 'READY') report.blocked.push({ task_key: key, reason: 'no longer ready to start' });
      else if (waiting.length) report.blocked.push({ task_key: key, reason: `waiting for ${waiting.join(', ')}` });
      else {
        this.move(p, key, 'DISPATCHED');
        this.emit(p, 'task.dispatched', key, {}, YOU);
        report.dispatched.push(key);
      }
    }
    return report;
  }

  cancelTask(slug: string, key: string, reason: string, actor: Actor = YOU): { task_key: string; state: TaskState } {
    const p = this.project(slug);
    const t = this.#task(p, key);
    if (isTerminal(t.state)) throw badTransition(`“${t.title}” is already closed.`);
    if (!reason.trim()) throw new ApiError('VALIDATION_ERROR', 'A reason is required.', 400);
    const open = p.attention.find((a) => a.task_key === key && a.status === 'OPEN');
    if (open) this.#close(p, open, 'CANCEL', reason, false, actor);
    this.move(p, key, 'CANCELED');
    this.emit(p, 'task.canceled', key, { reason }, actor);
    return { task_key: key, state: 'CANCELED' };
  }
  #close(p: ProjectRecord, a: AttentionRecord, decision: ResolveBody['decision'], comment: string | null, override: boolean, actor: Actor): void {
    Object.assign(a, { status: 'RESOLVED', decision, comment, resolved_by: actor.name, resolved_src: actor.source, resolved_at: this.now() });
    this.emit(p, 'attention.resolved', a.attention_key, { task_key: a.task_key, decision, override }, actor);
  }

  resolve(slug: string, key: string, body: ResolveBody, actor: Actor = YOU): AttentionDetail {
    const p = this.project(slug);
    const a = p.attention.find((x) => x.attention_key === key) ?? this.#throw(missing(key));
    if (a.status !== 'OPEN') throw conflict('Someone already decided this.');
    const t = this.#task(p, a.task_key);
    const override = body.override === true;
    const comment = body.comment?.trim() || null;
    const option = decisionOptions(a.reasons.map((r) => r.code), t).find((o) => o.decision === body.decision && o.override === override);
    if (!option) throw badTransition('That decision is not allowed for this item.');
    if (option.blockers.length) throw badTransition(option.blockers.join(' '));
    if (override && !comment) throw new ApiError('VALIDATION_ERROR', 'Write why you approve this anyway.', 400);
    const copy = p.files[t.task_key]?.text ?? null;
    if (body.decision === 'APPROVE' && copy !== null && sha256(copy) !== t.artifact_hash) {
      throw new ApiError('ARTIFACT_HASH_MISMATCH', 'The file is no longer the one that you see here.', 409, { field: 'stored_copy', expected: t.artifact_hash, received: sha256(copy) });
    }
    if (body.decision === 'REPIN_SPEC') this.#repin(p, t, body);

    this.#close(p, a, body.decision, comment, override, actor);
    if (body.decision === 'APPROVE') {
      this.grant(p, t.task_key, override ? 'HUMAN_OVERRIDE' : 'HUMAN_APPROVED', override ? a.reasons : null, actor.name);
    } else {
      this.move(p, t.task_key, resultOf(body.decision));
      if (body.decision === 'REQUEST_REVISION') Object.assign(t, { ambiguity_flag: false, ambiguity_note: null });
      if (body.decision === 'REJECT') this.emit(p, 'task.rejected', t.task_key, { reason: comment }, actor);
      if (body.decision === 'CANCEL') this.emit(p, 'task.canceled', t.task_key, { reason: comment }, actor);
    }
    return this.attentionDetail(slug, key);
  }
  #repin(p: ProjectRecord, t: TaskRecord, body: ResolveBody): void {
    const approved = this.#spec(p, t.spec_key).revisions.find((r) => r.status === 'APPROVED');
    if (!approved || body.to_rev !== approved.rev) throw conflict('A newer version was approved. Choose it again.');
    const known = approved.reqs.flatMap((r) => r.criteria.map((c) => c.ac_key));
    if (!body.ac_keys?.length || !body.ac_keys.every((k) => known.includes(k))) {
      throw new ApiError('VALIDATION_ERROR', 'Choose at least one check from the approved version.', 400);
    }
    this.voidChecks(p, t.task_key, 'REPIN_SPEC');
    Object.assign(t, {
      rev: approved.rev, ac_keys: body.ac_keys, claimed_by: null, artifact_uri: null, artifact_hash: null, spec_drift_flag: false, spec_drift_rev: null,
    });
  }

  verify(slug: string): { verified: number } {
    const p = this.project(slug);
    let prev = 'GENESIS';
    for (const g of p.grants) {
      if (g.prev_hash !== prev || this.#grantHash(g) !== g.grant_hash) {
        throw conflict(`The chain breaks at ${g.grant_key}.`, { grant_key: g.grant_key });
      }
      prev = g.grant_hash;
    }
    return { verified: p.grants.length };
  }
  flush(slug: string, retryDead: boolean): { queued: number } {
    const p = this.project(slug);
    const on = new Set(p.webhooks.filter((w) => w.enabled).map((w) => w.wh_key));
    const due = p.outbox.filter((o) => on.has(o.wh_key) && (o.status === 'PENDING' || (retryDead && o.status === 'DEAD')));
    for (const o of due) Object.assign(o, { status: 'SENT', attempts: o.status === 'DEAD' ? 1 : o.attempts + 1, sent_at: this.now(), last_error: null });
    this.emit(p, 'webhook.flushed', slug, { queued: due.length, retry_dead: retryDead }, YOU);
    return { queued: due.length };
  }
  disableWebhook(slug: string, key: string): Webhook {
    const p = this.project(slug);
    const hook = p.webhooks.find((w) => w.wh_key === key) ?? this.#throw(missing(key));
    hook.enabled = false;
    for (const o of p.outbox) if (o.wh_key === key && o.status === 'PENDING') Object.assign(o, { status: 'DEAD', last_error: 'The notification was turned off' });
    this.emit(p, 'webhook.removed', key, {}, YOU);
    return hook;
  }
  outboxCounts(): Record<OutboxStatus, number> {
    const counts: Record<OutboxStatus, number> = { PENDING: 0, DELIVERING: 0, SENT: 0, DEAD: 0 };
    for (const p of this.projects) for (const o of p.outbox) counts[o.status] += 1;
    return counts;
  }

  /** The report people download. Same plain words as the screens. */
  exportMarkdown(slug: string): string {
    const p = this.project(slug);
    const specs = p.specs.flatMap((s) => s.revisions.map((r) => [
      `## Spec: ${s.title}, version ${r.rev}`,
      `Spec number ${s.spec_key}. ${label(r.status)}. ${r.content}`,
      ...r.reqs.flatMap((q) => [`- ${q.title} (requirement number ${q.req_key})`, ...q.criteria.map((c) => `  - ${KIND_LABEL[c.kind]}: ${c.description} (check number ${c.ac_key})`)]),
    ].join('\n')));
    const nameOf = (a: Attestation): string => p.specs.flatMap((s) => s.revisions.flatMap((r) => r.reqs.flatMap((q) => q.criteria))).find((c) => c.ac_key === a.ac_key)?.description ?? a.ac_key;
    const tasks = p.tasks.map((t) => {
      const checks = p.attestations.filter((a) => a.task_key === t.task_key)
        .map((a) => `  - ${nameOf(a)}: ${label(a.status)}${a.void_reason ? `. ${VOID_LABEL[a.void_reason]}` : ''} (result number ${a.att_key})`);
      return [`- ${t.title}: ${label(t.state)} (task number ${t.task_key})`, `  Follows “${this.#spec(p, t.spec_key).title}”, version ${t.rev}.`, ...(t.artifact_hash ? [`  Fingerprint of the file: ${t.artifact_hash}`] : []), ...checks].join('\n');
    });
    const grants = p.grants.map((g) => [
      `- ${this.#task(p, g.task_key).title}: ${label(g.mode)} (receipt number ${g.grant_key})`, `  Issued: ${g.issued_at}`, `  Code of this receipt: ${g.grant_hash}`,
    ].join('\n'));
    return [`# Report: ${p.name}`, ...specs, '## Tasks and their check results', tasks.join('\n') || 'None', '## Receipts', grants.join('\n') || 'None'].join('\n\n') + '\n';
  }

  // ---- dev panel helpers: things other people and agents do

  /** Breaks one receipt on purpose, so "Verify receipt chain" can show its failure. */
  tamper(slug: string): void {
    const g = this.project(slug).grants[0];
    if (g) g.artifact_uri += '?edited';
  }
  /** Finishes checks on a running task: all pass, or one fails. */
  finishRunning(slug: string, pass: boolean): string | null {
    const p = this.project(slug);
    const t = p.tasks.find((x) => ['EVALUATING', 'SUBMITTED', 'IN_PROGRESS', 'DISPATCHED'].includes(x.state));
    if (!t) return null;
    t.claimed_by ??= 'builder';
    const uri = t.artifact_uri ?? `${slug}://artifacts/${t.title.toLowerCase().replace(/[^a-z]+/g, '-')}.txt`;
    this.bind(p, t.task_key, uri, { ...fileFor(uri, t.title), summary: 'I finished the work and handed it in again.' });
    this.move(p, t.task_key, 'EVALUATING');
    this.emit(p, 'task.evaluating', t.task_key);
    const machine = this.#criteria(p, t).filter((c) => c.kind !== 'HUMAN');
    const failing = pass ? undefined : (machine.find((c) => c.kind === 'DETERMINISTIC') ?? machine[0]);
    for (const c of machine) {
      this.attest(p, t.task_key, c.lineage_id, c === failing ? 'FAIL' : 'PASS', c.kind === 'EVAL' ? 0.95 : null, c === failing ? 'One test order failed.' : 'No problem found.');
    }
    if (failing) this.pause(p, t.task_key, [{ code: 'GATE_FAILED', detail: 'One test order failed.', ac_key: failing.ac_key }]);
    else if (t.risk === 'low' && machine.length === t.ac_keys.length) this.grant(p, t.task_key, 'AUTO', null, null);
    else this.pause(p, t.task_key, [{ code: t.risk === 'low' ? 'HUMAN_CRITERION' : 'LOW_RISK_REQUIRED', detail: 'All checks passed. A person has to sign off.' }]);
    return t.task_key;
  }
  /** A teammate resolves the most recent open item from the command line. */
  decideElsewhere(slug: string, key?: string): string | null {
    const open = this.project(slug).attention.filter((a) => a.status === 'OPEN');
    const item = key ? open.find((a) => a.attention_key === key) : open.at(-1);
    if (!item) return null;
    this.resolve(slug, item.attention_key, { decision: 'CANCEL', comment: 'No longer needed.', confirm: true }, { name: 'dewi', source: 'cli' });
    return item.attention_key;
  }
  lineagesOf(p: ProjectRecord, taskKey: string): Criterion[] {
    return this.#criteria(p, this.#task(p, taskKey)).sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  }
  claim(p: ProjectRecord, key: string, agent: string): void {
    this.move(p, key, 'IN_PROGRESS').claimed_by = agent;
    this.emit(p, 'task.claimed', key, { agent_name: agent }, { name: agent, source: 'mcp' });
  }
  addWebhook(p: ProjectRecord, url: string, events: string[], secret_ref: string, enabled = true): string {
    const wh_key = this.#next(p, 'WH');
    p.webhooks.push({ wh_key, url, events, secret_ref, enabled, created_at: this.now() });
    this.emit(p, 'webhook.added', wh_key, { url }, { name: 'sam', source: 'cli' });
    return wh_key;
  }
}
export type { ProjectRecord };
