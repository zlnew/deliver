import { test as base } from '@playwright/test';
import type { Api, ApiContext, ApiError, Position, WriteOptions } from '../../src/lib/api.ts';
import { createServerApi } from '../../src/lib/server.ts';
import type { NovaLitEvent } from '../../src/lib/types.ts';
import { serve, sha256, startNovaLit, startSite } from './novalit.mjs';
import type { NovaLit } from './novalit.mjs';

export { sha256 };
export const TEXT = 'Invoice export\nrows: 42\nstatus: ok\n';
let keys = 0;
export const write = (): WriteOptions => ({ idempotencyKey: `web-test-${(keys += 1)}-${Date.now()}` });

/** Opens the event stream and notes everything that it says. */
export function follow(api: Api, slug: string, since: Position | null) {
  const seen = { opened: [] as Position[], events: [] as NovaLitEvent[], keepalives: 0, closed: null as ApiError | null };
  const close = api.openEvents(slug, since, {
    onOpen: (p) => void seen.opened.push(p), onEvent: (e) => void seen.events.push(e), onKeepalive: () => void (seen.keepalives += 1), onClose: (e) => void (seen.closed = e),
  });
  return { seen, close };
}

/** One project with a bit of everything: TASK-001 landed, TASK-002 waits for the yes of the owner, TASK-003 has no
 *  work yet, and the proof of TASK-004 failed. Revision 2 of the plan waits to be read. */
async function seed({ call }: NovaLit, slug: string): Promise<void> {
  const at = `/projects/${slug}`;
  await call('POST', '/projects', { slug, name: 'Payments' });
  await call('POST', `${at}/webhooks`, { url: 'https://example.invalid/hook', events: ['*'], secret_ref: 'env:NOVALIT_TEST_SECRET' });
  await call('POST', `${at}/specs`, { title: 'Invoice export', content: '## Why\n- People can export invoices.' });
  await call('POST', `${at}/specs/SPEC-001/revisions/1/reqs`, { title: 'Export all rows', body: 'Nothing is left out.' });
  await call('PUT', `${at}/reqs/REQ-001/criteria`, { mode: 'append', criteria: [{ kind: 'PROOF', description: 'All rows are exported' }, { kind: 'HUMAN', description: 'You opened the file, and it reads well' }] });
  await call('POST', `${at}/specs/SPEC-001/revisions/1/approve`, { confirm: true });
  await call('POST', `${at}/tasks`, { spec_key: 'SPEC-001', rev: 1, tasks: [
    { title: 'Write the header', ac_keys: ['AC-001'] }, { title: 'Export invoices as a file', description: 'One row for each invoice.', ac_keys: ['AC-001', 'AC-002'] }, { title: 'Name the file', ac_keys: ['AC-001'] }, { title: 'Send the file', ac_keys: ['AC-001'] },
  ] });
  const uri = 'billing://artifacts/invoice%20export.txt';
  await handIn(call, slug, 'TASK-001', { uri, attestor: 'reader', copy: false });
  await handIn(call, slug, 'TASK-002', { uri });
  await handIn(call, slug, 'TASK-004', { uri, status: 'FAIL' });
  await call('POST', `${at}/specs/SPEC-001/revisions`, { content: '## Why\n- People can export invoices, sorted.' });
  // A new revision is a copy whose requirements have numbers of their own.
  const { reqs: [copy] } = await call<{ reqs: { req_key: string }[] }>('GET', `${at}/specs/SPEC-001?rev=2`);
  await call('POST', `${at}/specs/SPEC-001/revisions/2/reqs`, { req_key: copy!.req_key, title: 'Export all rows', body: 'Nothing is left out. The newest comes first.' });
  await call('POST', `${at}/specs/SPEC-001/revisions/2/propose`, {});
}
/** An agent hands in work for a task, and a result for its proof. */
export async function handIn(call: NovaLit['call'], slug: string, key: string, { text = TEXT, uri = 'billing://artifacts/invoice-export.txt', copy = true, status = 'PASS', attestor }: { text?: string; uri?: string; copy?: boolean; status?: 'PASS' | 'FAIL' | null; attestor?: string } = {}): Promise<void> {
  await call('POST', `/projects/${slug}/tasks/${key}/artifact`, { artifact_uri: uri, artifact_hash: sha256(text), summary: 'Exports all 42 rows.', ...(copy ? { artifact_text: text } : {}) });
  if (status) await call('POST', `/projects/${slug}/tasks/${key}/attestations`, { ac_key: 'AC-001', artifact_hash: sha256(text), status, light: { text: status === 'PASS' ? '42 rows exported' : '40 rows exported' }, summary: status === 'PASS' ? 'All 42 rows are there.' : 'Only 40 rows are there.', ...(attestor ? { attestor } : {}) });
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
  novalit: NovaLit;
  site: string;
}
export const test = base.extend<Fixtures, Shared>({
  novalit: [async ({}, use, info) => {
    const novalit = await startNovaLit(7510 + info.parallelIndex);
    await use(novalit);
    await novalit.remove();
  }, { scope: 'worker' }],
  site: [async ({ novalit }, use, info) => {
    const site = await startSite(7520 + 2 * info.parallelIndex, novalit.base, { serve });
    await use(site.url);
    site.close();
  }, { scope: 'worker' }],
  slug: async ({ novalit }, use, info) => {
    const slug = `billing-${info.testId.slice(-8)}-${info.repeatEachIndex}${info.retry}`;
    await seed(novalit, slug);
    await use(slug);
  },
  client: async ({ novalit }, use) => {
    const refused: (string | null)[] = [];
    await use({ token: () => novalit.token, onUnauthorized: (token) => void refused.push(token), refused });
  },
  api: async ({ novalit, client }, use) => use(createServerApi(client, { base: novalit.base })),
});
export { expect } from '@playwright/test';
