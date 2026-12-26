import { ApiError } from '../lib/api.ts';
import type { EventOptions, ResolveBody, ResolveResult } from '../lib/api.ts';
import type {
  Attestation, AttentionRow, Check, Criterion, CriterionKind, Decision, NovaLitEvent, Grant, GrantMode, Listener, PlanToRead, Project, ProofState, Proposal, Proven, QuestionToAnswer, Shown, SpecDetail, SpecImpact, SpecRow, SpecStatus,
  StopReason, TaskBundle, TaskRow, TaskState,
} from '../lib/types.ts';
import type { Scenario } from './controls.svelte.ts';
import { fill } from './data.ts';

export const missing = (what: string): ApiError => new ApiError('NOT_FOUND', `${what} was not found.`, 404);
const refused = (code: 'CONFLICT' | 'INVALID_TRANSITION' | 'VALIDATION_ERROR', message = 'Something changed first. You see how it is now.'): ApiError => new ApiError(code, message, code === 'VALIDATION_ERROR' ? 400 : 409);

/** 64 characters that depend on the text. No real fingerprint, but the same text always has the same. */
export function hashOf(text: string): string {
  let out = '';
  for (let round = 0; round < 8; round += 1) {
    let h = 2166136261 ^ (round * 40503);
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

interface Rev {
  proposal: Proposal;
  rev: number;
  status: SpecStatus;
  content: string;
  created_at: string;
  created_by: string;
  approved_at: string | null;
  reqs: { req_key: string; lineage_id: string; title: string; body: string; criteria: Criterion[] }[];
}
interface Spec {
  spec_key: string;
  title: string;
  revs: Rev[];
}
interface Task extends Omit<TaskRow, 'checks'> {
  acs: Criterion[];
  yes: boolean;
  file: { text: string | null; summary: string | null; at: string } | null;
}
interface MockProject extends Omit<Project, 'stats'> {
  events: NovaLitEvent[];
  specs: Spec[];
  tasks: Task[];
  results: Attestation[];
  attention: AttentionRow[];
  grants: Grant[];
  listeners: Listener[];
  count: Record<string, number>;
  /** Tasks by what they check. Made again after a change. */
  touched: Map<string, Task[]> | null;
}
/** A plan as an agent writes it: each requirement with its checks. A name stays the same thing in the next revision. */
export interface Draft {
  title: string;
  content: string;
  by: string;
  reqs: { name: string; title: string; body?: string; checks: { name: string; kind?: CriterionKind; text: string }[] }[];
}

/** The simulated server's data, with the rules of the real one. */
export class Store {
  readonly projects: MockProject[] = [];
  readonly #listeners = new Set<(event: NovaLitEvent) => void>();
  #count = 0;
  /** While the data is made, things happened in the past. */
  clock: number | null = null;

  constructor(scenario: Scenario) {
    if (scenario !== 'empty-db') fill(this);
  }
  now(): string {
    return new Date(this.clock ?? Date.now()).toISOString();
  }
  add(slug: string, name: string): void {
    this.projects.push({ slug, name, description: null, archived_at: null, created_at: this.now(), events: [], specs: [], tasks: [], results: [], attention: [], grants: [], listeners: [], count: {}, touched: null });
    this.happen(slug, 'project.created', slug);
  }
  project(slug: string): MockProject {
    const found = this.projects.find((p) => p.slug === slug);
    if (!found) throw missing(`Project ${slug}`);
    return found;
  }
  view({ slug, name, description, archived_at, created_at }: MockProject): Project {
    return { slug, name, description, archived_at, created_at, stats: { by_state: {}, open_attention: 0, latest_grants: [], draft_specs: 0 } };
  }
  #key(p: MockProject, kind: string): string {
    p.count[kind] = (p.count[kind] ?? 0) + 1;
    return `${kind}-${String(p.count[kind]).padStart(3, '0')}`;
  }

  subscribe(fn: (event: NovaLitEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  /** Something happened in a project: it is written down and told to every open stream. */
  happen(slug: string, type: string, entity_key: string, payload: Record<string, unknown> = {}, actor = 'agent'): NovaLitEvent {
    this.#count += 1;
    const p = this.project(slug);
    p.touched = null;
    const event: NovaLitEvent = { event_id: `EVT-${String(this.#count).padStart(6, '0')}`, project: slug, type, entity_key, actor, source: 'cli', payload, created_at: this.now() };
    p.events.push(event);
    this.#listeners.forEach((fn) => fn(event));
    return event;
  }
  rename(slug: string, name: string): void {
    this.project(slug).name = name;
    this.happen(slug, 'project.updated', slug);
  }
  events(slug: string, { order = 'asc', type, q = '' }: EventOptions = {}): NovaLitEvent[] {
    const events = this.project(slug).events.filter((e) => (!type || e.type === type) && (!q || e.entity_key === q || JSON.stringify(e.payload).includes(q)));
    return order === 'desc' ? events.toReversed() : events;
  }

  // --- plans ---
  #spec(slug: string, key: string): Spec {
    const found = this.project(slug).specs.find((s) => s.spec_key === key);
    if (!found) throw missing(`Spec number ${key}`);
    return found;
  }
  /** An agent writes a plan, or the next revision of one. */
  draft(slug: string, { title, content, by, reqs }: Draft, of?: string, state: Proposal['state'] = 'PROPOSED', words: string | null = null): string {
    const p = this.project(slug);
    const spec: Spec = of ? this.#spec(slug, of) : { spec_key: this.#key(p, 'SPEC'), title, revs: [] };
    if (!of) p.specs.push(spec);
    const last = spec.revs.at(-1);
    if (last?.status === 'DRAFT') last.status = 'SUPERSEDED';
    spec.title = title;
    spec.revs.push({
      rev: spec.revs.length + 1, proposal: { state, by: state === 'WRITING' ? null : by, at: state === 'WRITING' ? null : this.now(), words }, status: 'DRAFT', content, created_at: this.now(), created_by: by, approved_at: null,
      reqs: reqs.map((r) => ({
        req_key: this.#key(p, 'REQ'), lineage_id: `${spec.spec_key}/${r.name}`, title: r.title, body: r.body ?? '',
        criteria: r.checks.map((c) => ({ ac_key: this.#key(p, 'AC'), lineage_id: `${spec.spec_key}/${r.name}/${c.name}`, kind: c.kind ?? 'PROOF', description: c.text })),
      })),
    });
    this.happen(slug, 'spec.drafted', spec.spec_key, {}, by);
    return spec.spec_key;
  }
  #words = (r: Rev['reqs'][number]): string => JSON.stringify([r.title, r.body, r.criteria.map((c) => [c.lineage_id, c.kind, c.description])]);
  /** The active tasks whose part of the plan is another one in this revision. */
  #affected(slug: string, spec: Spec, next: Rev): Task[] {
    return this.project(slug).tasks.filter((t) => t.spec_key === spec.spec_key && t.rev !== next.rev && (t.state === 'OPEN' || t.state === 'NEEDS_ATTENTION')
      && spec.revs.find((r) => r.rev === t.rev)!.reqs.filter((r) => r.criteria.some((c) => t.acs.some((a) => a.ac_key === c.ac_key)))
        .some((r) => { const same = next.reqs.find((n) => n.lineage_id === r.lineage_id); return !same || this.#words(same) !== this.#words(r); }));
  }
  impact(slug: string, key: string, rev: number): SpecImpact {
    const spec = this.#spec(slug, key);
    const next = spec.revs.find((r) => r.rev === rev);
    if (next?.status !== 'DRAFT') throw refused('INVALID_TRANSITION');
    return { spec_key: key, rev, affected_tasks: this.#affected(slug, spec, next).map(({ task_key, title, state, rev: of }) => ({ task_key, title, state, rev: of })) };
  }
  approve(slug: string, key: string, rev: number) {
    const spec = this.#spec(slug, key);
    const next = spec.revs.find((r) => r.rev === rev);
    if (!next) throw missing(`Spec number ${key}`);
    if (next.status !== 'DRAFT' || next.proposal.state === 'REJECTED') throw refused('INVALID_TRANSITION');
    for (const r of spec.revs) if (r.status === 'APPROVED') r.status = 'SUPERSEDED';
    next.status = 'APPROVED';
    next.approved_at = this.now();
    const drifted = this.#affected(slug, spec, next);
    this.happen(slug, 'spec.approved', key, {}, 'you');
    for (const t of drifted) {
      Object.assign(t, { spec_drift_flag: true, spec_drift_rev: rev, state: 'NEEDS_ATTENTION' });
      this.#ask(slug, t, { code: 'SPEC_DRIFT', detail: `${key} revision ${rev}` });
    }
    return { spec_key: key, rev, status: next.status, drifted_tasks: drifted.map((t) => t.task_key) };
  }
  /** The owner sends a proposed plan back, or lets it go. */
  turn(slug: string, key: string, rev: number, decision: 'REQUEST_REVISION' | 'REJECT', words: string): { state: Proposal['state'] } {
    const next = this.#spec(slug, key).revs.find((r) => r.rev === rev);
    if (!words.trim()) throw refused('VALIDATION_ERROR', 'Words are needed.');
    if (next?.status !== 'DRAFT' || next.proposal.state !== 'PROPOSED') throw refused('INVALID_TRANSITION');
    next.proposal = { ...next.proposal, state: decision === 'REJECT' ? 'REJECTED' : 'CHANGES', at: this.now(), words };
    this.happen(slug, decision === 'REJECT' ? 'spec.rejected' : 'spec.revision_requested', key, { comment: words }, 'you');
    return { state: next.proposal.state };
  }
  /** The page only asks for it. The listener has the command, and calls when it is awake. No event tells of that. */
  callAgain(slug: string, name: string): { name: string } {
    const l = this.#listener(slug, name);
    const newest = l.lost.at(-1);
    l.behind += l.lost.length;
    l.lost = [];
    if (l.state !== 'AWAY') {
      l.state = 'TRYING';
      setTimeout(() => Object.assign(l, { state: 'LISTENING', behind: 0, heard: newest ? { type: newest.type, about: newest.about, title: newest.title, at: newest.at } : l.heard }), 2500);
    }
    return { name };
  }
  forget(slug: string, name: string): { name: string } {
    const p = this.project(slug);
    if (this.#listener(slug, name).state !== 'AWAY') throw refused('CONFLICT');
    p.listeners = p.listeners.filter((l) => l.name !== name);
    return { name };
  }
  #listener(slug: string, name: string): Listener {
    const found = this.project(slug).listeners.find((l) => l.name === name);
    if (!found) throw missing('This listener');
    return found;
  }
  ask(slug: string, key: string, by: string, text: string): void {
    this.find(slug, key).questions.push({ text, by, at: this.now(), answer: null, answered_at: null });
    this.happen(slug, 'task.asked', key, { task_key: key }, by);
  }
  answer(slug: string, key: string, answer: string): { task_key: string } {
    const t = this.find(slug, key);
    const q = t.questions.find((x) => x.answer === null);
    if (!answer.trim()) throw refused('VALIDATION_ERROR', 'Words are needed.');
    if (!q) throw refused('INVALID_TRANSITION');
    Object.assign(q, { answer, answered_at: this.now() });
    this.happen(slug, 'task.answered', key, { task_key: key }, 'you');
    this.#settle(slug, t);
    return { task_key: key };
  }
  questions(slug: string): QuestionToAnswer[] {
    return this.project(slug).tasks.flatMap((t) => { const q = t.state === 'OPEN' || t.state === 'NEEDS_ATTENTION' ? t.questions.find((x) => x.answer === null) : null; return q ? [{ task_key: t.task_key, title: t.title, text: q.text, by: q.by, at: q.at }] : []; });
  }
  #identity = (c: Criterion, r: { title: string; body: string }): string => JSON.stringify([c.lineage_id, c.kind, c.description, r.title, r.body]);
  #touching(slug: string): Map<string, Task[]> {
    const p = this.project(slug);
    if (p.touched) return p.touched;
    const by = new Map<string, Task[]>();
    const words = new Map(p.specs.flatMap((s) => s.revs.flatMap((v) => v.reqs.flatMap((r) => r.criteria.map((c) => [c.ac_key, this.#identity(c, r)] as const)))));
    for (const t of p.tasks) for (const c of t.acs) {
      const id = words.get(c.ac_key)!;
      const list = by.get(id);
      if (list) list.push(t);
      else by.set(id, [t]);
    }
    return (p.touched = by);
  }
  #proof(slug: string, id: string): ProofState {
    const all = this.#touching(slug).get(id) ?? [];
    const of = (t: Task): Check => this.checks(slug, t).find((c) => t.acs.some((a) => a.ac_key === c.ac_key && id.includes(JSON.stringify(a.lineage_id).slice(1, -1) + '"')))!;
    const open = all.filter((t) => t.state === 'OPEN' || t.state === 'NEEDS_ATTENTION');
    if (open.some((t) => of(t).status === 'FAILED')) return 'FAILED';
    const last = all.findLast((t) => t.state === 'DELIVERED');
    return !open.length && last && of(last).status === 'PASSED' ? 'PROVEN' : 'NO_PROOF';
  }
  spec(slug: string, key: string, rev: number | null = null): SpecDetail {
    const spec = this.#spec(slug, key);
    const now = rev === null ? spec.revs.at(-1)! : spec.revs.find((r) => r.rev === rev);
    if (!now) throw missing(`Spec number ${key}`);
    const reqs = now.reqs.map((r) => {
      const criteria = r.criteria.map((c) => ({ ...c, proof: now.status === 'DRAFT' ? 'NO_PROOF' as const : this.#proof(slug, this.#identity(c, r)) }));
      const proof: ProofState = criteria.some((c) => c.proof === 'FAILED') ? 'FAILED' : criteria.length && criteria.every((c) => c.proof === 'PROVEN') ? 'PROVEN' : 'NO_PROOF';
      return { ...r, criteria, proof };
    });
    const proven: Proven = { done: reqs.filter((r) => r.proof === 'PROVEN').length, total: reqs.length };
    const counts = spec.revs.find((r) => r.status === 'APPROVED');
    return {
      spec_key: key, title: spec.title, created_at: spec.revs[0]!.created_at, created_by: now.created_by, approved_at: now.approved_at, rev: now.rev, status: now.status,
      revisions: spec.revs.map((r) => ({ rev: r.rev, status: r.status, approved_at: r.approved_at, proposal: r.status === 'DRAFT' ? r.proposal : null })), proven, proposal: now.status === 'DRAFT' ? now.proposal : null,
      ...(now.status === 'DRAFT' ? { approved: counts ? { rev: counts.rev, proven: this.spec(slug, key, counts.rev).proven } : null } : {}),
      content: now.content, content_hash: hashOf(now.content), approval_note: null, approved_by: now.approved_at ? 'you' : null, reqs,
    };
  }
  specs(slug: string): SpecRow[] {
    return this.project(slug).specs.map((s) => {
      const { content: _content, content_hash: _hash, approval_note: _note, approved_by: _by, reqs, ...row } = this.spec(slug, s.spec_key);
      return { ...row, reqs: reqs.map(({ req_key, title, proof }) => ({ req_key, title, proof })) };
    });
  }
  plans(slug: string): PlanToRead[] {
    return this.project(slug).specs.flatMap((s) => {
      const r = s.revs.at(-1)!;
      return r.status === 'DRAFT' && r.proposal.state === 'PROPOSED' && r.reqs.some((q) => q.criteria.length) ? [{ spec_key: s.spec_key, title: s.title, rev: r.rev, created_by: r.created_by, created_at: r.created_at }] : [];
    });
  }

  // --- tasks ---
  find(slug: string, key: string): Task {
    const found = this.project(slug).tasks.find((t) => t.task_key === key);
    if (!found) throw missing(`Task number ${key}`);
    return found;
  }
  /** An agent makes a task. `names` are those of the checks in the plan. */
  plan(slug: string, spec_key: string, title: string, description: string, names: string[]): string {
    const p = this.project(slug);
    const rev = this.#spec(slug, spec_key).revs.find((r) => r.status === 'APPROVED')!;
    const task: Task = {
      task_key: this.#key(p, 'TASK'), spec_key, rev: rev.rev, title, description, questions: [], state: 'OPEN', submitted_by: null, artifact_uri: null, artifact_hash: null, spec_drift_flag: false, spec_drift_rev: null, needs_new_work: false,
      acs: rev.reqs.flatMap((r) => r.criteria).filter((c) => names.includes(c.lineage_id.split('/').at(-1)!)), yes: false, file: null, created_at: this.now(), updated_at: this.now(),
    };
    p.tasks.push(task);
    this.happen(slug, 'task.created', task.task_key);
    return task.task_key;
  }
  #current(slug: string, t: Task): Attestation[] {
    return this.#resultsOf(slug, t.task_key).filter((r) => !r.voided_at);
  }
  readonly #byTask = new Map<string, Attestation[]>();
  #resultsOf(slug: string, key: string): Attestation[] {
    return this.#byTask.get(`${slug}/${key}`) ?? [];
  }
  checks(slug: string, t: Task): Check[] {
    const results = this.#current(slug, t);
    return t.acs.map(({ ac_key, kind, description }) => {
      const r = results.findLast((x) => x.ac_key === ac_key);
      return {
        ac_key, kind, description, status: kind === 'HUMAN' ? (t.yes ? 'PASSED' : 'MISSING') : !r ? 'MISSING' : r.status === 'PASS' ? 'PASSED' : 'FAILED',
        result: r && kind === 'PROOF' ? { att_key: r.att_key, light: r.light, attestor: r.attestor, by_worker: r.attestor === t.submitted_by, summary: r.summary, uri: r.evidence_uri, created_at: r.created_at } : null,
      };
    });
  }
  row(slug: string, t: Task): TaskRow {
    const { acs: _acs, yes: _yes, file: _file, ...row } = t;
    return { ...row, checks: this.checks(slug, t) };
  }
  tasks(slug: string, state?: TaskState, spec?: string): TaskRow[] {
    return this.project(slug).tasks.filter((t) => (!state || t.state === state) && (!spec || t.spec_key === spec)).map((t) => this.row(slug, t));
  }
  task(slug: string, key: string): TaskBundle {
    const p = this.project(slug);
    const t = this.find(slug, key);
    return { ...this.row(slug, t), criteria: t.acs, attestations: this.#current(slug, t), attention: p.attention.findLast((a) => a.task_key === key && a.status === 'OPEN') ?? null, grant: p.grants.find((g) => g.task_key === key) ?? null };
  }
  results(slug: string, key: string): Attestation[] {
    this.find(slug, key);
    return this.#resultsOf(slug, key);
  }
  #void(slug: string, key: string, why: Attestation['void_reason']): void {
    for (const r of this.#resultsOf(slug, key)) if (!r.voided_at) Object.assign(r, { voided_at: this.now(), void_reason: why });
  }
  /** An agent hands in a version of the work. */
  launch(slug: string, key: string, by: string, text: string | null, summary: string | null = null, uri = `files://${key.toLowerCase()}/work.md`): void {
    const t = this.find(slug, key);
    if (t.state !== 'OPEN') throw refused('INVALID_TRANSITION');
    this.#void(slug, key, 'ARTIFACT_HASH_CHANGED');
    Object.assign(t, { submitted_by: by, artifact_uri: uri, artifact_hash: hashOf(text ?? `${key} ${this.now()}`), needs_new_work: false, file: { text, summary, at: this.now() }, updated_at: this.now() });
    this.happen(slug, 'task.artifact_submitted', key, { task_key: key, artifact_hash: t.artifact_hash, artifact_uri: uri, summary }, by);
    this.#settle(slug, t);
  }
  /** Somebody sends a result for the newest version. `check` is its place in the task. */
  show(slug: string, key: string, check: number, ok: boolean, attestor: string, summary: string | null = null, evidence_uri: string | null = null, shown: Shown | null = null): void {
    const p = this.project(slug);
    const t = this.find(slug, key);
    const ac_key = t.acs[check]!.ac_key;
    for (const r of this.#current(slug, t)) if (r.ac_key === ac_key) Object.assign(r, { voided_at: this.now(), void_reason: 'SUPERSEDED' });
    const att_key = this.#key(p, 'ATT');
    const list = this.#byTask.get(`${slug}/${key}`) ?? [];
    this.#byTask.set(`${slug}/${key}`, list);
    const light = !shown ? null : 'text' in shown ? { kind: 'text' as const, sha256: hashOf(shown.text), size_bytes: new TextEncoder().encode(shown.text).length }
      : { kind: 'image/webp' as const, sha256: hashOf(shown.picture), size_bytes: atob(shown.picture.split(',')[1]!).length };
    if (shown) this.#lights.set(`${slug}/${att_key}`, shown);
    list.push({ light, id: `id-${att_key}`, att_key, task_key: key, ac_key, artifact_hash: t.artifact_hash!, status: ok ? 'PASS' : 'FAIL', score: null, summary, evidence_uri, attestor, source: 'cli', voided_at: null, void_reason: null, created_at: this.now() });
    t.updated_at = this.now();
    this.happen(slug, 'attestation.submitted', att_key, { task_key: key }, attestor);
    this.#settle(slug, t);
  }
  readonly #lights = new Map<string, Shown>();
  light(slug: string, key: string): Shown {
    const found = this.#lights.get(`${slug}/${key}`);
    if (!found) throw missing(`Result number ${key}`);
    return found;
  }
  /** Everything that somebody can send passed: it is complete, or it asks the owner. */
  #settle(slug: string, t: Task): void {
    const checks = this.checks(slug, t);
    if (t.state !== 'OPEN' || t.questions.some((q) => q.answer === null) || checks.some((c) => c.kind === 'PROOF' && c.status !== 'PASSED')) return;
    const eyes = checks.find((c) => c.kind === 'HUMAN');
    if (!eyes) return void this.#land(slug, t, 'AUTO');
    t.state = 'NEEDS_ATTENTION';
    this.#ask(slug, t, { code: 'HUMAN_CRITERION', detail: `${eyes.ac_key} needs your yes`, ac_key: eyes.ac_key });
  }
  #ask(slug: string, t: Task, reason: StopReason): void {
    const p = this.project(slug);
    const open = p.attention.find((a) => a.task_key === t.task_key && a.status === 'OPEN');
    if (open) open.reasons = [reason];
    else p.attention.push({ attention_key: this.#key(p, 'ATN'), task_key: t.task_key, reasons: [reason], status: 'OPEN', decision: null, comment: null, resolved_by: null, resolved_src: null, resolved_at: null, created_at: this.now(), task_title: t.title });
    this.happen(slug, open ? 'attention.updated' : 'attention.opened', (open ?? p.attention.at(-1)!).attention_key, { task_key: t.task_key });
  }
  #land(slug: string, t: Task, mode: GrantMode, reasons: StopReason[] | null = null): string {
    const p = this.project(slug);
    t.state = 'DELIVERED';
    t.updated_at = this.now();
    const grant: Grant = {
      grant_key: this.#key(p, 'GRT'), task_key: t.task_key, spec_key: t.spec_key, rev: t.rev, artifact_uri: t.artifact_uri!, artifact_hash: t.artifact_hash!, attestation_ids: this.#current(slug, t).map((r) => r.id),
      mode, override_reasons_json: reasons, approved_by: mode === 'AUTO' ? null : 'you', prev_hash: p.grants.at(-1)?.grant_hash ?? 'GENESIS', grant_hash: '', issued_at: this.now(),
    };
    grant.grant_hash = this.#seal(grant);
    p.grants.push(grant);
    this.happen(slug, 'grant.issued', grant.grant_key, { task_key: t.task_key });
    this.happen(slug, 'task.delivered', t.task_key, { task_key: t.task_key });
    return grant.grant_key;
  }
  #seal = ({ grant_hash: _own, ...grant }: Grant): string => hashOf(JSON.stringify(grant));
  verify(slug: string): number {
    const { grants } = this.project(slug);
    const bad = grants.find((g, i) => g.grant_hash !== this.#seal(g) || g.prev_hash !== (grants[i - 1]?.grant_hash ?? 'GENESIS'));
    if (bad) throw new ApiError('CONFLICT', 'A record was changed.', 409, { grant_key: bad.grant_key });
    return grants.length;
  }
  #close(slug: string, item: AttentionRow, decision: Decision, comment?: string): void {
    Object.assign(item, { status: 'RESOLVED', decision, comment: comment ?? null, resolved_by: 'you', resolved_src: 'web', resolved_at: this.now() });
    this.happen(slug, 'attention.resolved', item.attention_key, { task_key: item.task_key, attention_key: item.attention_key, decision }, 'you');
  }
  item(slug: string, key: string): AttentionRow {
    const found = this.project(slug).attention.find((a) => a.attention_key === key);
    if (!found) throw missing(`Question number ${key}`);
    return found;
  }
  decide(slug: string, key: string, { decision, comment, to_rev, ac_keys }: ResolveBody): ResolveResult {
    const item = this.item(slug, key);
    if (item.status !== 'OPEN') throw refused('CONFLICT');
    const t = this.find(slug, item.task_key);
    if (t.spec_drift_flag !== (decision === 'REPIN_SPEC') && decision !== 'CANCEL') throw refused('INVALID_TRANSITION');
    if (decision === 'REQUEST_REVISION' && !comment?.trim()) throw refused('VALIDATION_ERROR', 'Words are needed.');
    if (decision === 'REPIN_SPEC') {
      const next = this.#spec(slug, t.spec_key).revs.find((r) => r.status === 'APPROVED')!;
      const acs = next.reqs.flatMap((r) => r.criteria).filter((c) => ac_keys?.includes(c.ac_key));
      if (to_rev !== next.rev || acs.length !== ac_keys?.length || acs.length < t.acs.length) throw refused('VALIDATION_ERROR', 'These checks are not enough.');
      this.#void(slug, t.task_key, 'REPIN_SPEC');
      Object.assign(t, { state: 'OPEN', rev: next.rev, acs, submitted_by: null, artifact_uri: null, artifact_hash: null, file: null, spec_drift_flag: false, spec_drift_rev: null, needs_new_work: false });
    } else if (decision === 'REQUEST_REVISION') Object.assign(t, { state: 'OPEN', needs_new_work: true });
    else if (decision === 'REJECT') t.state = 'REJECTED';
    else if (decision === 'CANCEL') t.state = 'CANCELED';
    else t.yes = true;
    t.updated_at = this.now();
    this.#close(slug, item, decision, comment);
    const grant_key = decision === 'APPROVE' ? this.#land(slug, t, 'HUMAN_APPROVED') : null;
    return { attention_key: key, task_key: t.task_key, task_state: t.state, grant_key, grant_mode: grant_key ? 'HUMAN_APPROVED' : null };
  }
  accept(slug: string, key: string, comment: string): Omit<ResolveResult, 'attention_key'> {
    const t = this.find(slug, key);
    if (!comment.trim()) throw refused('VALIDATION_ERROR', 'Words are needed.');
    if (t.state !== 'OPEN' || !t.artifact_hash || t.needs_new_work || t.questions.some((q) => q.answer === null)) throw refused('INVALID_TRANSITION');
    const reasons = this.checks(slug, t).filter((c) => c.status !== 'PASSED').map((c) => ({ code: c.status === 'FAILED' ? 'GATE_FAILED' : 'MISSING_EVIDENCE', detail: c.description, ac_key: c.ac_key }));
    return { task_key: key, task_state: 'DELIVERED', grant_key: this.#land(slug, t, 'HUMAN_OVERRIDE', reasons), grant_mode: 'HUMAN_OVERRIDE' };
  }
  cancel(slug: string, key: string, reason: string): { task_key: string; state: TaskState } {
    const t = this.find(slug, key);
    if (!reason.trim()) throw refused('VALIDATION_ERROR', 'Words are needed.');
    if (t.state !== 'OPEN' && t.state !== 'NEEDS_ATTENTION') throw refused('INVALID_TRANSITION');
    t.state = 'CANCELED';
    t.updated_at = this.now();
    this.happen(slug, 'task.canceled', key, { task_key: key }, 'you');
    const item = this.project(slug).attention.find((a) => a.task_key === key && a.status === 'OPEN');
    if (item) this.#close(slug, item, 'CANCEL', reason);
    return { task_key: key, state: t.state };
  }

}
