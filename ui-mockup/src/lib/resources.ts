import { allPages } from './api.ts';
import { client } from './client.ts';
import type { QueryOptions } from './query.svelte.ts';
import type {
  Attestation, AttentionDetail, AttentionRow, AttentionStatus, DeliverEvent, Doctor, Grant, OutboxRow, Project, RefDetail,
  RefMeta, SpecDetail, SpecRow, SubmittedFile, TaskBundle, TaskRow, Webhook,
} from './types.ts';
import type { View } from './router.svelte.ts';
import { queries } from './query.svelte.ts';

/** Every read the UI does, with its cache key and the tags that make it stale. */
const list = <T>(slug: string, name: string, tags: string[], read: (signal: AbortSignal) => Promise<T>): QueryOptions<T> =>
  ({ key: `${slug}/${name}`, tags, fetch: read });

export const PROJECTS_KEY = 'projects';
export const projectsQuery = (): QueryOptions<Project[]> => ({
  key: PROJECTS_KEY, tags: ['project'], fetch: (signal) => allPages((o) => client.api.listProjects(o), signal),
});
export const projectQuery = (slug: string): QueryOptions<Project> =>
  list(slug, 'project', ['project'], (signal) => client.api.getProject(slug, { signal }));

export const attentionQuery = (slug: string, status: AttentionStatus): QueryOptions<AttentionRow[]> =>
  list(slug, `attention:${status}`, ['attention'], (signal) => allPages((o) => client.api.listAttention(slug, status, o), signal));
/** A review with the file it is about, so nobody decides before the file is there. */
export type ReviewItem = AttentionDetail & { file: SubmittedFile | null };
export const attentionDetailQuery = (slug: string, row: Pick<AttentionRow, 'attention_key' | 'task_key'>): QueryOptions<ReviewItem> =>
  list(slug, `attention/${row.attention_key}`, [row.attention_key, row.task_key, 'attention'], async (signal) => {
    const item = client.api.getAttention(slug, row.attention_key, { signal });
    // From a link the task is not known yet. Then the file waits for the review itself.
    const [found, file] = await Promise.all([item, client.api.getFile(slug, row.task_key || (await item).task_key, { signal })]);
    return { ...found, file };
  });
export const fileQuery = (slug: string, key: string): QueryOptions<SubmittedFile | null> =>
  list(slug, `file/${key}`, [key], (signal) => client.api.getFile(slug, key, { signal }));

export const tasksQuery = (slug: string): QueryOptions<TaskRow[]> =>
  list(slug, 'tasks', ['tasks'], (signal) => allPages((o) => client.api.listTasks(slug, o), signal));
export interface TaskDetail {
  task: TaskBundle;
  attestations: Attestation[];
  file: SubmittedFile | null;
}
export const taskDetailQuery = (slug: string, key: string): QueryOptions<TaskDetail> =>
  list(slug, `task/${key}`, [key], async (signal) => {
    const [task, attestations, file] = await Promise.all([
      client.api.getTask(slug, key, { signal }),
      allPages((o) => client.api.listAttestations(slug, key, o), signal),
      client.api.getFile(slug, key, { signal }),
    ]);
    return { task, attestations, file };
  });

export const specsQuery = (slug: string): QueryOptions<SpecRow[]> =>
  list(slug, 'specs', ['specs'], (signal) => allPages((o) => client.api.listSpecs(slug, o), signal));
export const specDetailQuery = (slug: string, key: string, rev: number): QueryOptions<SpecDetail> =>
  list(slug, `spec/${key}@${rev}`, ['specs', key], (signal) => client.api.getSpec(slug, key, rev, { signal }));
export const refsQuery = (slug: string): QueryOptions<RefMeta[]> =>
  list(slug, 'refs', ['refs'], (signal) => allPages((o) => client.api.listRefs(slug, o), signal));
export const refQuery = (slug: string, key: string): QueryOptions<RefDetail> =>
  list(slug, `ref/${key}`, [key], (signal) => client.api.getRef(slug, key, { signal }));

export const grantsQuery = (slug: string): QueryOptions<Grant[]> =>
  list(slug, 'grants', ['grants'], (signal) => allPages((o) => client.api.listGrants(slug, o), signal));
export const eventsQuery = (slug: string): QueryOptions<DeliverEvent[]> =>
  list(slug, 'events', ['events'], async (signal) => (await allPages((o) => client.api.listEvents(slug, o), signal)).reverse());
export const webhooksQuery = (slug: string): QueryOptions<Webhook[]> =>
  list(slug, 'webhooks', ['webhooks'], (signal) => allPages((o) => client.api.listWebhooks(slug, o), signal));
export const outboxQuery = (slug: string): QueryOptions<OutboxRow[]> =>
  list(slug, 'outbox', ['outbox'], (signal) => allPages((o) => client.api.listOutbox(slug, o), signal));
export const doctorQuery = (slug: string): QueryOptions<Doctor> =>
  list(slug, 'doctor', ['grants', 'outbox'], (signal) => client.api.doctor({ signal }));

/** Called on pointerdown and hover of a nav item: the list is often there before the page is. */
export function prefetchView(slug: string, view: View): void {
  if (view === 'attention') queries.prefetch(attentionQuery(slug, 'OPEN'));
  if (view === 'tasks') queries.prefetch(tasksQuery(slug));
  if (view === 'specs') queries.prefetch(specsQuery(slug));
  if (view === 'ledger') {
    queries.prefetch(grantsQuery(slug));
    queries.prefetch(tasksQuery(slug));
  }
  if (view === 'pulse') {
    queries.prefetch(attentionQuery(slug, 'OPEN'));
    queries.prefetch(grantsQuery(slug));
    queries.prefetch(outboxQuery(slug));
  }
}
