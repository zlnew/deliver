import { test as base } from '@playwright/test';
import type { Api, ApiContext, ApiError, Position, WriteOptions } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import type { DeliverEvent } from '../../src/lib/types.ts';
import { serve, serverHas, sha256, startDeliver, startSite } from './deliver.mjs';
import type { Deliver } from './deliver.mjs';

export { sha256 };
export type Part =
  | 'A1 task titles and check states on rows' | 'A2 versions and draft counts' | 'A3 text of the submitted file' | 'A4 history and stream from now'
  | 'A5 preview of an approval' | 'A6 names in the message list' | 'A7 words of the report' | 'A8 exact message';
/** A test that proves a part of section 6 which the server may not have yet. It runs every time,
 *  whole. Until `serverHas` in deliver.mjs says that the server has the part, it is expected to fail, and the run
 *  gets red when it passes: then the server has the part, and the mark must go. */
export function needs(...parts: Part[]): void {
  const missing = parts.filter((part) => !serverHas(part.split(' ')[0]!));
  test.fail(missing.length > 0, `needs server ${missing.join(', ')}`);
}

export const TEXT = 'Invoice export\nrows: 42\nstatus: ok\n';
let keys = 0;
export const write = (): WriteOptions => ({ idempotencyKey: `web-test-${(keys += 1)}-${Date.now()}` });

/** Opens the event stream and notes everything that it says. */
export function follow(api: Api, slug: string, since: Position | null) {
  const seen = { opened: [] as Position[], events: [] as DeliverEvent[], keepalives: 0, closed: null as ApiError | null };
  const close = api.openEvents(slug, since, {
    onOpen: (p) => void seen.opened.push(p), onEvent: (e) => void seen.events.push(e), onKeepalive: () => void (seen.keepalives += 1), onClose: (e) => void (seen.closed = e),
  });
  return { seen, close };
}

/** One project with a bit of everything:
 *  TASK-001 done, TASK-002 waits for a person, TASK-003 ready, TASK-004 waits for TASK-003,
 *  TASK-005 has a question. SPEC-001 has a draft of version 2 that changes what TASK-002 follows. */
async function seed({ call }: Deliver, slug: string): Promise<void> {
  const at = `/projects/${slug}`;
  await call('POST', '/projects', { slug, name: 'Payments' });
  await call('POST', `${at}/webhooks`, { url: 'https://example.invalid/hook', events: ['*'], secret_ref: 'env:DELIVER_TEST_SECRET' });
  await call('POST', `${at}/refs`, { title: 'Export rules', version: '1', sha256: sha256('rules'), text_excerpt: 'All rows.' });
  await call('POST', `${at}/specs`, { title: 'Invoice export', content: 'People can export invoices.' });
  await call('POST', `${at}/specs/SPEC-001/revisions/1/reqs`, { title: 'Export all rows', body: 'Nothing is left out.', ref_keys: ['REF-001'] });
  await call('PUT', `${at}/reqs/REQ-001/criteria`, { mode: 'append', criteria: [{ kind: 'DETERMINISTIC', description: 'All rows are exported' }] });
  await call('POST', `${at}/specs/SPEC-001/revisions/1/approve`, { confirm: true });
  const task = (title: string, risk = 'low', depends_on: string[] = []) => ({ title, risk, ac_keys: ['AC-001'], ...(depends_on.length ? { depends_on } : {}) });
  await call('POST', `${at}/tasks`, { spec_key: 'SPEC-001', rev: 1, tasks: [task('Write the header'), task('Export invoices as a file', 'high'), task('Name the file'), task('Send the file', 'low', ['TASK-003']), task('Sort the rows')] });
  for (const key of ['TASK-001', 'TASK-002', 'TASK-003', 'TASK-005']) await call('POST', `${at}/tasks/${key}/ready`, {});
  await call('POST', `${at}/tasks/dispatch`, { task_keys: ['TASK-001', 'TASK-002', 'TASK-005'] });
  for (const key of ['TASK-001', 'TASK-002', 'TASK-005']) await call('POST', `${at}/tasks/${key}/claim`, { agent_name: 'writer' });
  for (const key of ['TASK-001', 'TASK-002']) {
    await call('POST', `${at}/tasks/${key}/artifact`, { artifact_uri: 'billing://artifacts/invoice%20export.txt', artifact_hash: sha256(TEXT), summary: 'Exports all 42 rows.' });
    await call('POST', `${at}/tasks/${key}/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(TEXT), status: 'PASS', summary: 'All 42 rows are there.' });
  }
  await call('POST', `${at}/tasks/TASK-005/ambiguity`, { reason: 'By date or by number?' });
  await call('POST', `${at}/specs/SPEC-001/revisions`, { content: 'People can export invoices, sorted.' });
  // A new version is a copy whose requirements have numbers of their own.
  const { reqs: [copy] } = await call<{ reqs: { req_key: string }[] }>('GET', `${at}/specs/SPEC-001?rev=2`);
  await call('POST', `${at}/specs/SPEC-001/revisions/2/reqs`, { req_key: copy!.req_key, title: 'Export all rows', body: 'Nothing is left out. The newest comes first.' });
}

interface Client extends ApiContext {
  /** Tokens that the server refused. */
  refused: (string | null)[];
}
interface Fixtures {
  /** A project of its own for each test. */
  slug: string;
  client: Client;
  api: Api;
}
interface Shared {
  deliver: Deliver;
  site: string;
}
export const test = base.extend<Fixtures, Shared>({
  deliver: [async ({}, use, info) => {
    const deliver = await startDeliver(7510 + info.parallelIndex);
    await use(deliver);
    await deliver.remove();
  }, { scope: 'worker' }],
  site: [async ({ deliver }, use, info) => {
    const site = await startSite(7520 + 2 * info.parallelIndex, deliver.base, { serve });
    await use(site.url);
    site.close();
  }, { scope: 'worker' }],
  slug: async ({ deliver }, use, info) => {
    const slug = `billing-${info.testId.slice(-8)}-${info.repeatEachIndex}${info.retry}`;
    await seed(deliver, slug);
    await use(slug);
  },
  client: async ({ deliver }, use) => {
    const refused: (string | null)[] = [];
    await use({ token: () => deliver.token, onUnauthorized: (token) => void refused.push(token), refused });
  },
  api: async ({ deliver, client }, use) => use(createServerApi(client, { base: deliver.base })),
});
export { expect } from '@playwright/test';
