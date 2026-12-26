import { allPages } from './api.ts';
import { client } from './client.ts';
import { queries } from './query.svelte.ts';
import type { QueryOptions } from './query.svelte.ts';
import type { Route } from './router.svelte.ts';
import type {
  Attestation, AttentionRow, Criterion, NovaLitEvent, Grant, Listener, PlanToRead, Project, QuestionToAnswer, Shown, SpecDetail, SpecImpact, SpecRow, SubmittedFile, TaskBundle, TaskRow, WholeFile,
} from './types.ts';

/** Every read the UI does, with its cache key and the tags that make it stale. The key of what belongs to
 *  one project begins with its name and a slash: that is forgotten when the project is left. */
export const projectsQuery = (): QueryOptions<Project[]> => ({
  key: 'projects', tags: ['project'], fetch: (signal) => allPages((o) => client.api.listProjects(o), signal),
});
const own = <T>(slug: string, name: string, tags: string[], fetch: (signal: AbortSignal) => Promise<T>): QueryOptions<T> => ({ key: `${slug}/${name}`, tags, fetch });

/** What waits for the owner. */
export interface Waiting {
  items: AttentionRow[];
  plans: PlanToRead[];
  questions: QuestionToAnswer[];
}
export const waitingQuery = (slug: string): QueryOptions<Waiting> => own(slug, 'waiting', ['attention'], async (signal) => {
  let plans: PlanToRead[] = [];
  let questions: QuestionToAnswer[] = [];
  const items = await allPages(async (o) => {
    const page = await client.api.listAttention(slug, 'OPEN', o);
    if (!o.cursor) { plans = page.plans; questions = page.questions; }
    return page;
  }, signal);
  // A probe can wait for two things. It stands here once, with the one that its page asks first.
  const changed = new Set(items.filter((a) => a.reasons.some((r) => r.code === 'SPEC_DRIFT')).map((a) => a.task_key));
  const asked = questions.filter((q) => !changed.has(q.task_key));
  return { items: items.filter((a) => !asked.some((q) => q.task_key === a.task_key)), plans, questions: asked };
});
export const specsQuery = (slug: string): QueryOptions<SpecRow[]> => own(slug, 'specs', ['specs'], (signal) => allPages((o) => client.api.listSpecs(slug, o), signal));
export const specQuery = (slug: string, key: string, rev: number | null): QueryOptions<SpecDetail> =>
  own(slug, `spec/${key}/${rev ?? 'newest'}`, ['specs', key], (signal) => client.api.getSpec(slug, key, rev, { signal }));
export const impactQuery = (slug: string, key: string, rev: number): QueryOptions<SpecImpact> =>
  own(slug, `impact/${key}/${rev}`, ['tasks', key], (signal) => client.api.getSpecImpact(slug, key, rev, { signal }));

export const tasksQuery = (slug: string): QueryOptions<TaskRow[]> => own(slug, 'tasks', ['tasks'], (signal) => allPages((o) => client.api.listTasks(slug, o), signal));
/** Tasks that are not over, and only those: a project can have a thousand that are. */
export const openTasksQuery = (slug: string): QueryOptions<TaskRow[]> => own(slug, 'open-tasks', ['tasks'], async (signal) =>
  (await Promise.all((['OPEN', 'NEEDS_ATTENTION'] as const).map((state) => allPages((o) => client.api.listTasks(slug, { ...o, state }), signal)))).flat());

/** The tasks of a plan. A task keeps the check numbers of the revision it was made for, so the other
 *  revisions are read too, once each. */
export interface Missions {
  tasks: TaskRow[];
  /** Revision and check number, to the check as it was there. */
  checks: Map<string, Criterion & { requirement: string }>;
}
/** A requirement as people read it. Another text is another requirement and needs its own proof. */
export const wordsOf = (r: { title: string; body: string }): string => JSON.stringify([r.title, r.body]);
export const missionsQuery = (slug: string, spec: string): QueryOptions<Missions> => own(slug, `missions/${spec}`, ['tasks', spec], async (signal) => {
  const tasks = await allPages((o) => client.api.listTasks(slug, { ...o, spec_key: spec }), signal);
  const revisions = await Promise.all([...new Set(tasks.map((t) => t.rev))].map((rev) => client.api.getSpec(slug, spec, rev, { signal })));
  return { tasks, checks: new Map(revisions.flatMap((s) => s.reqs.flatMap((r) => r.criteria.map((c) => [`${s.rev}/${c.ac_key}`, { ...c, requirement: wordsOf(r) }] as const)))) };
});

/** One task, with what happened to it. */
export interface TaskStory {
  task: TaskBundle;
  /** Every version that was handed in, oldest first. */
  launches: { hash: string; by: string; at: string; results: Attestation[] }[];
  /** What the owner wrote with the newest decision. */
  words: string | null;
}
export const taskQuery = (slug: string, key: string): QueryOptions<TaskStory> => own(slug, `task/${key}`, [key], async (signal) => {
  const history = (type: string): Promise<NovaLitEvent[]> => allPages((o) => client.api.listEvents(slug, { ...o, type, q: key }), signal);
  const [task, results, submits, decisions] = await Promise.all([
    client.api.getTask(slug, key, { signal }), allPages((o) => client.api.listAttestations(slug, key, o), signal), history('task.artifact_submitted'), history('attention.resolved'),
  ]);
  const last = decisions.findLast((e) => e.payload['task_key'] === key);
  const launches = submits.filter((e) => e.entity_key === key).map((e, i, all) => {
    // The same bytes can come in twice. A result belongs to the hand-in before it.
    const until = all[i + 1]?.created_at;
    return { hash: String(e.payload['artifact_hash']), by: e.actor, at: e.created_at, results: results.filter((r) => r.artifact_hash === e.payload['artifact_hash'] && r.created_at >= e.created_at && (!until || r.created_at < until)) };
  });
  return { task, launches, words: last ? (await client.api.getAttention(slug, last.entity_key, { signal })).comment : null };
});
/** The text of the work, for the version that the page shows. */
export const fileQuery = (slug: string, key: string, hash: string): QueryOptions<SubmittedFile | null> => own(slug, `file/${key}/${hash}`, [key], (signal) => client.api.getFile(slug, key, { signal }));
/** All of the text of one exact version. That never changes. */
export const wholeFileQuery = (slug: string, key: string, hash: string): QueryOptions<WholeFile> => own(slug, `whole/${key}/${hash}`, [], (signal) => client.api.getWholeFile(slug, key, hash, { signal }));
/** The light of one result. That never changes either. */
export const lightQuery = (slug: string, att: string): QueryOptions<Shown> => own(slug, `light/${att}`, [], (signal) => client.api.getLight(slug, att, { signal }));

export const grantsQuery = (slug: string): QueryOptions<Grant[]> => own(slug, 'grants', ['grants'], (signal) => allPages((o) => client.api.listGrants(slug, o), signal));
export const listenersQuery = (slug: string): QueryOptions<Listener[]> => own(slug, 'listeners', ['listeners'], (signal) => client.api.listListeners(slug, { signal }));
/** What to compare a revision with: the plan that counts now, or else the one before. */
export function baseOf(s: SpecDetail): number | null {
  const before = s.revisions.filter((r) => r.rev < s.rev);
  return (before.findLast((r) => r.status !== 'DRAFT' && r.approved_at) ?? before.at(-1))?.rev ?? null;
}
/** Gets everything that is on a page, so that it can come whole. */
export async function prepare({ slug, view, key, part }: Route): Promise<void> {
  if (!slug || !view) return;
  const all = (...list: QueryOptions<unknown>[]): Promise<unknown> => Promise.all(list.map((o) => queries.ready(o)));
  if (view === 'now') await all(specsQuery(slug), openTasksQuery(slug), waitingQuery(slug));
  else if (view === 'plans') await all(specsQuery(slug), waitingQuery(slug));
  else if (view === 'records') await all(grantsQuery(slug), tasksQuery(slug));
  else if (view === 'beacons') await all(listenersQuery(slug));
  else if (view === 'plan') {
    const [s] = await Promise.all([queries.ready(specQuery(slug, key!, /^\d+$/.test(part ?? '') ? Number(part) : null)), queries.ready(missionsQuery(slug, key!))]);
    const base = s?.status === 'DRAFT' ? baseOf(s) : null;
    if (base !== null) await all(specQuery(slug, key!, base));
  } else {
    const t = (await queries.ready(taskQuery(slug, key!)))?.task;
    if (t) await all(specQuery(slug, t.spec_key, t.rev), ...(t.artifact_hash ? [fileQuery(slug, key!, t.artifact_hash)] : []));
  }
}
