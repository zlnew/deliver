import { ApiError, allPages } from './api.ts';
import { client } from './client.ts';
import type { Query, QueryOptions } from './query.svelte.ts';
import type {
  Attestation, AttentionDetail, AttentionRow, AttentionStatus, DeliverEvent, Doctor, Grant, OutboxRow, Project, RefDetail,
  RefMeta, SpecDetail, SpecImpact, SpecRow, SubmittedFile, TaskBundle, TaskRow, Webhook, WebhookMessage, WholeFile,
} from './types.ts';
import type { View } from './router.svelte.ts';
import { changedCopies } from './changed.ts';
import { queries } from './query.svelte.ts';
import { withFile } from './withfile.ts';
import type { WithFile } from './withfile.ts';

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
export type ReviewItem = AttentionDetail & WithFile;
export const attentionDetailQuery = (slug: string, row: Pick<AttentionRow, 'attention_key' | 'task_key'>): QueryOptions<ReviewItem> =>
({
  ...list(slug, `attention/${row.attention_key}`, [row.attention_key, 'attention'], (signal) =>
    changedCopies.compare(slug, () => withFile((key, o) => client.api.getFile(slug, key, o), signal, () => client.api.getAttention(slug, row.attention_key, { signal }), (item) => item.task, row.task_key))),
  tagsOf: (item) => [item.task_key],
});
export const fileQuery = (slug: string, key: string): QueryOptions<SubmittedFile | null> =>
  list(slug, `file/${key}`, [key], async (signal) =>
    (await changedCopies.compare(slug, async () => ({ file: await client.api.getFile(slug, key, { signal }) }))).file);

/** The whole text of a file that is shown in part. It belongs to one exact copy, so a cached answer
 *  is as good as a new one. When the stored copy is another by now, that is noted at
 *  once, and the review is read again. */
export const wholeFileQuery = (slug: string, { task_key, artifact_hash, content_hash }: SubmittedFile): QueryOptions<WholeFile> =>
  list(slug, `whole/${task_key}/${artifact_hash}/${content_hash}`, [], async (signal) => {
    const again = (e: ApiError): never => {
      changedCopies.add(slug, { task_key, artifact_hash, content_hash });
      queries.invalidate(task_key);
      throw e;
    };
    const whole = await client.api.getWholeFile(slug, task_key, artifact_hash, { signal }).catch((e: unknown) => {
      if (e instanceof ApiError && e.code === 'ARTIFACT_HASH_MISMATCH') return again(e);
      throw e;
    });
    return whole.content_hash === content_hash ? whole : again(new ApiError('ARTIFACT_HASH_MISMATCH', 'The stored copy is no longer the one that you see here.', 409));
  });

export const tasksQuery = (slug: string): QueryOptions<TaskRow[]> =>
  list(slug, 'tasks', ['tasks'], (signal) => allPages((o) => client.api.listTasks(slug, o), signal));
export interface TaskDetail extends WithFile {
  task: TaskBundle;
  attestations: Attestation[];
}
export const taskDetailQuery = (slug: string, key: string): QueryOptions<TaskDetail> =>
  list(slug, `task/${key}`, [key], (signal) => changedCopies.compare(slug, () => withFile((key, o) => client.api.getFile(slug, key, o), signal, async () => {
    const [task, attestations] = await Promise.all([client.api.getTask(slug, key, { signal }), allPages((o) => client.api.listAttestations(slug, key, o), signal)]);
    return { task, attestations };
  }, (found) => found.task, key)));
/** Results of one task, the voided ones too. */
export const attestationsQuery = (slug: string, key: string): QueryOptions<Attestation[]> =>
  list(slug, `results/${key}`, [key], (signal) => allPages((o) => client.api.listAttestations(slug, key, o), signal));

export const specsQuery = (slug: string): QueryOptions<SpecRow[]> =>
  list(slug, 'specs', ['specs'], (signal) => allPages((o) => client.api.listSpecs(slug, o), signal));
export const specDetailQuery = (slug: string, key: string, rev: number): QueryOptions<SpecDetail> =>
  list(slug, `spec/${key}@${rev}`, ['specs', key], (signal) => client.api.getSpec(slug, key, rev, { signal }));
/** What approving this draft would pause. */
export const impactQuery = (slug: string, key: string, rev: number): QueryOptions<SpecImpact> =>
  list(slug, `impact/${key}@${rev}`, ['specs', 'tasks', key], (signal) => client.api.getSpecImpact(slug, key, rev, { signal }));
export const refsQuery = (slug: string): QueryOptions<RefMeta[]> =>
  list(slug, 'refs', ['refs'], (signal) => allPages((o) => client.api.listRefs(slug, o), signal));
export const refQuery = (slug: string, key: string): QueryOptions<RefDetail> =>
  list(slug, `ref/${key}`, [key], (signal) => client.api.getRef(slug, key, { signal }));

export const grantsQuery = (slug: string): QueryOptions<Grant[]> =>
  list(slug, 'grants', ['grants'], (signal) => allPages((o) => client.api.listGrants(slug, o), signal));
export interface History {
  /** Newest first. */
  rows: DeliverEvent[];
  more: boolean;
}
/** The newest `count` entries that match. The server searches; it takes at most 200 characters. */
export const historyQuery = (slug: string, { q, type }: { q: string; type: string }, count: number, after: Query<History> | null): QueryOptions<History> => ({
  ...list(slug, `events:${JSON.stringify([q, type, count])}`, ['events'], async (signal) => {
    const rows: DeliverEvent[] = [];
    let cursor: string | null = null;
    do {
      const page = await client.api.listEvents(slug, { order: 'desc', q: [...q.trim()].slice(0, 200).join(''), type, limit: Math.min(200, count - rows.length), cursor, signal });
      rows.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor && rows.length < count);
    return { rows, more: cursor !== null };
  }),
  after,
});
/** The exact message about an event, or which part of it is missing. */
export interface FoundMessage {
  message: WebhookMessage | null;
  missing: 'entry' | 'receipt' | null;
}
export const messageQuery = (slug: string, eventId: string): QueryOptions<FoundMessage> =>
  list<FoundMessage>(slug, `message/${eventId}`, [], async (signal) => {
    const event = (await client.api.listEvents(slug, { event_id: eventId, signal })).items[0];
    if (!event) return { message: null, missing: 'entry' };
    if (event.type !== 'task.delivered' && event.type !== 'grant.issued') return { message: event, missing: null };
    const key = event.payload['grant_key'];
    if (typeof key !== 'string') return { message: null, missing: 'receipt' };
    try {
      return { message: { ...event, grant: await client.api.getGrant(slug, key, { signal }) }, missing: null };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NOT_FOUND') return { message: null, missing: 'receipt' };
      throw e;
    }
  });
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
