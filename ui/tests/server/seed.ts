import { seed as fill } from '../../src/mock/seed.ts';
import { Store } from '../../src/mock/store.ts';
import { sha256 } from './deliver.mjs';
import type { Deliver } from './deliver.mjs';

/** The data of the simulator on a real server, sent through the REST API. Nothing is written down a
 *  second time: the simulator fills its own store, every step of that is noted, and the same steps are
 *  then taken here in the same order. So the numbers are the same too: ATN-003 is the same review.
 *
 *  The server has rules that the store leaves to its seed:
 *  - It finishes a low-risk task by itself as soon as every check passed. Where the simulator keeps such
 *    a task open, the last result is not sent.
 *  - It stops at the first result that is not a pass. So the passes are sent first.
 *  - It takes no question about a task that already waits for a person, and no other reason beside
 *    one. So a question comes alone: ATN-005 has no missing result beside it.
 *  - A task that waits for another one is not ready: TASK-008 stays a draft.
 *  - Deliveries of messages, dates and names of agents that decide are its own. */
type Step = { [K in keyof Calls]: { name: K; args: Parameters<Calls[K]>; made: ReturnType<Calls[K]> } }[keyof Calls];
type Calls = Pick<Store, (typeof STEPS)[number]>;
const STEPS = ['addProject', 'addRef', 'addSpec', 'addRevision', 'approveSpec', 'addTask', 'move', 'claim', 'bind', 'attest', 'pause', 'grant', 'resolve', 'addWebhook', 'spoilFile'] as const;

export function script(): { steps: Step[]; store: Store } {
  const steps: Step[] = [];
  const proto = Store.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const own = STEPS.map((name) => [name, proto[name]!] as const);
  let depth = 0;
  for (const [name, call] of own) {
    proto[name] = function (this: Store, ...args: unknown[]) {
      // A step that is part of another one happens by itself on the server too.
      const step = { name, args, made: undefined as unknown };
      if (depth === 0) steps.push(step as unknown as Step);
      depth += 1;
      try {
        return (step.made = call.apply(this, args));
      } finally {
        depth -= 1;
      }
    };
  }
  try {
    return { store: fill('normal'), steps };
  } finally {
    for (const [name, call] of own) proto[name] = call;
  }
}

interface Req { req_key: string; title: string; body: string; criteria: { ac_key: string; description: string }[] }
type Wanted = Parameters<Store['addRevision']>[3][number];

export async function seedServer({ call, breakCopy }: Deliver): Promise<Store> {
  const { steps, store } = script();
  /** Check numbers, by `project spec version check`. */
  const acs = new Map<string, string>();
  const titles = new Map<string, string>();
  const revision = (slug: string, spec: string, rev: number) => call<{ reqs: Req[] }>('GET', `/projects/${slug}/specs/${spec}?rev=${rev}`);

  async function revise(slug: string, spec: string, content: string, wanted: Wanted[], rev: number): Promise<void> {
    const at = `/projects/${slug}/specs/${spec}/revisions`;
    if (rev === 1) await call('POST', `/projects/${slug}/specs`, { title: titles.get(`${slug} ${spec}`), content });
    else await call('POST', at, { content });
    // A new version is a copy of the last one.
    const { reqs: copied } = await revision(slug, spec, rev);
    for (const old of copied) if (!wanted.some((r) => r.title === old.title)) await call('DELETE', `${at}/${rev}/reqs/${old.req_key}`, { confirm: true });
    for (const { title, body, refs, criteria } of wanted) {
      const old = copied.find((r) => r.title === title);
      if (old?.body === body) continue;
      const { req_key } = await call<{ req_key: string }>('POST', `${at}/${rev}/reqs`, { ...(old ? { req_key: old.req_key } : {}), title, body, ref_keys: refs ?? [] });
      if (old) continue;
      await call('PUT', `/projects/${slug}/reqs/${req_key}/criteria`, {
        mode: 'append',
        criteria: criteria.map((c) => ({ kind: c.kind, description: c.text, ...(c.threshold === undefined ? {} : { threshold: c.threshold, borderline_min: c.band }) })),
      });
    }
    const made = (await revision(slug, spec, rev)).reqs.flatMap((r) => r.criteria);
    for (const c of wanted.flatMap((r) => r.criteria)) acs.set(`${slug} ${spec} ${rev} ${c.id}`, made.find((m) => m.description === c.text)!.ac_key);
  }

  const taskOf = (slug: string, key: string) => store.project(slug).tasks.find((t) => t.task_key === key)!;
  for (const [i, step] of steps.entries()) {
    const later = steps.slice(i + 1);
    if (step.name === 'addProject') {
      const [slug, name, description] = step.args;
      await call('POST', '/projects', { slug, name, description });
    } else if (step.name === 'approveSpec') {
      const [slug, spec, rev, note] = step.args;
      await call('POST', `/projects/${slug}/specs/${spec}/revisions/${rev}/approve`, { confirm: true, ...(note ? { note } : {}) });
    } else if (step.name === 'resolve') {
      const [slug, key, { decision, override, comment }] = step.args;
      await call('POST', `/projects/${slug}/attention/${key}/resolve`, { decision, confirm: true, ...(override ? { override } : {}), ...(comment ? { comment } : {}) });
    } else if (step.name === 'spoilFile') {
      const [slug, key] = step.args;
      breakCopy(slug, key, store.project(slug).files[key]!.text!);
    } else {
      const { slug } = step.args[0];
      const at = `/projects/${slug}`;
      if (step.name === 'addRef') {
        const [p, title, version, uri, text_excerpt] = step.args;
        await call('POST', `${at}/refs`, { title, version, uri, sha256: p.refs.find((r) => r.ref_key === step.made)!.sha256, text_excerpt });
      } else if (step.name === 'addSpec') titles.set(`${slug} ${step.made}`, step.args[1]);
      else if (step.name === 'addRevision') await revise(slug, step.args[1], step.args[2], step.args[3], step.made);
      else if (step.name === 'addWebhook') {
        const [, url, events, secret_ref, enabled] = step.args;
        const { wh_key } = await call<{ wh_key: string }>('POST', `${at}/webhooks`, { url, events, secret_ref });
        if (enabled === false) await call('DELETE', `${at}/webhooks/${wh_key}`, { confirm: true });
      } else if (step.name === 'addTask') {
        // Tasks in a row for one version are planned together, because one waits for a later one.
        const same = (s: Step | undefined): s is Extract<Step, { name: 'addTask' }> => s?.name === 'addTask' && s.args[0].slug === slug && s.args[1].spec === step.args[1].spec && s.args[1].rev === step.args[1].rev;
        const tasks = steps.filter((s) => s.name === 'addTask');
        const here = tasks.indexOf(step);
        if (here > 0 && same(tasks[here - 1])) continue;
        const end = tasks.findIndex((s, n) => n > here && !same(s));
        const run = tasks.slice(here, end < 0 ? undefined : end).filter(same);
        const { spec, rev } = step.args[1];
        await call('POST', `${at}/tasks`, {
          spec_key: spec, rev,
          tasks: run.map(({ args: [, t] }) => ({ title: t.title, risk: t.risk, ac_keys: t.acs.map((c) => acs.get(`${slug} ${spec} ${rev} ${c}`)), ...(t.description ? { description: t.description } : {}), ...(t.dependsOn ? { depends_on: t.dependsOn } : {}) })),
        });
      } else {
        const key = step.args[1];
        const task = taskOf(slug, key);
        const next = later.find((s) => ['bind', 'pause', 'grant'].includes(s.name) && (s.args[0] as { slug?: string }).slug === slug && s.args[1] === key);
        if (step.name === 'move' && step.args[2] === 'READY') {
          if (task.depends_on.every((d) => taskOf(slug, d).state === 'DELIVERED')) await call('POST', `${at}/tasks/${key}/ready`, {});
        } else if (step.name === 'move' && step.args[2] === 'DISPATCHED') await call('POST', `${at}/tasks/dispatch`, { task_keys: [key] });
        else if (step.name === 'claim') await call('POST', `${at}/tasks/${key}/claim`, { agent_name: step.args[2] });
        else if (step.name === 'bind') {
          const [, , artifact_uri, file] = step.args;
          const artifact_hash = file.text === null ? sha256(`${artifact_uri} ${file.size}`) : sha256(file.text);
          await call('POST', `${at}/tasks/${key}/artifact`, { artifact_uri, artifact_hash, summary: file.summary, ...(file.text === null ? {} : { artifact_text: file.text }) });
          const results = later.slice(0, next ? later.indexOf(next) : undefined).filter((s) => s.name === 'attest').filter((s) => s.args[0].slug === slug && s.args[1] === key);
          results.sort((a, b) => Number(a.args[3] !== 'PASS') - Number(b.args[3] !== 'PASS'));
          const machine = store.lineagesOf(store.project(slug), key).filter((c) => c.kind !== 'HUMAN');
          const finishes = task.risk === 'low' && machine.length === task.ac_keys.length && results.every((r) => r.args[3] === 'PASS') && machine.every((c) => results.some((r) => r.args[2] === c.lineage_id));
          if (finishes && next?.name !== 'grant') {
            const last = results.at(-1)!.args[2];
            while (results.at(-1)?.args[2] === last) results.pop();
          }
          for (const { args: [, , lineage, status, score, summary] } of results) {
            await call('POST', `${at}/tasks/${key}/attestations`, { ac_key: acs.get(`${slug} ${task.spec_key} ${task.rev} ${lineage}`), artifact_hash, status, ...(score === null ? {} : { score }), summary });
          }
        } else if (step.name === 'pause') {
          const question = step.args[2].find((r) => r.code === 'AMBIGUITY_FLAGGED');
          if (question) await call('POST', `${at}/tasks/${key}/ambiguity`, { reason: question.detail });
          else if ((await call<{ state: string }>('GET', `${at}/tasks/${key}`)).state !== 'NEEDS_ATTENTION') await call('POST', `${at}/tasks/${key}/evaluate`, {});
        }
      }
    }
  }
  return store;
}
