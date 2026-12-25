import type { AttestationStatus, Decision, ReasonCode, Risk, StopReason, TaskState } from '../lib/types.ts';
import type { Scenario } from './controls.svelte.ts';
import { fileFor } from './files.ts';
import { SYSTEM, Store, YOU } from './store.ts';
import type { CriterionInput, ProjectRecord, RequirementInput } from './store.ts';

const MINUTE = 60_000;

/** One line of history for a task. The builder below replays it through the real store rules, so
 *  events, voided checks, receipts and the hash chain all come from the same code as live writes. */
interface Story {
  title: string;
  description?: string;
  state: TaskState;
  risk?: Risk;
  spec?: string;
  rev?: number;
  acs?: string[];
  dependsOn?: string[];
  uri?: string;
  /** Results per criterion. Default: every machine check passes. null leaves it without a result. */
  results?: Record<string, AttestationStatus | null>;
  score?: number;
  /** Earlier checks: the file changed, a check ran twice. */
  history?: boolean;
  /** Results exist only for an older file. */
  outdated?: string[];
  reasons?: ReasonCode[];
  note?: string;
  /** How a person closed it. */
  decision?: { choice: Decision; override?: boolean; comment: string };
}

const DETAIL: Record<ReasonCode, string> = {
  SPEC_DRIFT: 'This task follows an older version.',
  TRIES_USED: 'work: The totals are still wrong after three tries.',
  GATE_FAILED: 'Two of 48 test orders were paid back above the regional limit.',
  FLAG_NOT_ALLOWED: 'database: The report adds a table for refunds.',
  LOW_RISK_REQUIRED: 'This task is marked high risk.',
  EVAL_BORDERLINE: 'The score is 0.87 out of 1. It needs more than 0.90 to pass by itself.',
  HUMAN_CRITERION: 'All other checks passed.',
  AMBIGUITY_FLAGGED: 'The agent asked a question.',
  MISSING_EVIDENCE: 'The automatic test has not reported a result.',
  STALE_EVIDENCE: 'The file changed after the last check ran.',
};
const AGENTS = ['builder', 'writer', 'planner', 'reviewer'];

function tell(store: Store, p: ProjectRecord, story: Story, index: number): void {
  const step = (minutes: number): void => {
    if (store.clock !== null) store.clock += minutes * MINUTE;
  };
  const spec = story.spec ?? 'SPEC-001';
  const rev = story.rev ?? 2;
  const reasons = story.reasons ?? [];
  const key = store.addTask(p, {
    title: story.title, spec, rev, risk: story.risk ?? 'low', acs: story.acs ?? ['tender', 'cap', 'accuracy'],
    dependsOn: story.dependsOn, description: story.description,
  });
  step(1);
  if (story.state === 'DRAFT') return;
  store.move(p, key, 'READY');
  store.emit(p, 'task.ready', key, {}, { name: 'planner', source: 'mcp' });
  if (story.state === 'READY') return;
  store.move(p, key, 'DISPATCHED');
  store.emit(p, 'task.dispatched', key, {}, YOU);
  if (story.state === 'DISPATCHED') return;
  step(2);
  store.claim(p, key, AGENTS[index % AGENTS.length] ?? 'builder');
  if (story.state === 'IN_PROGRESS') return;

  const questionOnly = reasons.includes('AMBIGUITY_FLAGGED') && story.results === undefined;
  if (!questionOnly) {
    const uri = story.uri ?? `${p.slug}://artifacts/${story.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`;
    const checks = store.lineagesOf(p, key).filter((c) => c.kind !== 'HUMAN');
    const report = (lineage: string): void => {
      const c = checks.find((x) => x.lineage_id === lineage);
      const status = story.results?.[lineage] === undefined ? 'PASS' : story.results[lineage];
      if (!c || !status) return;
      const score = c.kind === 'EVAL' ? (story.score ?? 0.96) : null;
      store.attest(p, key, lineage, status, score, status === 'FAIL' ? DETAIL.GATE_FAILED : status === 'BORDERLINE' ? DETAIL.EVAL_BORDERLINE : 'No problem found.');
    };
    if (story.history || story.outdated) {
      store.bind(p, key, uri, fileFor(uri, story.title, 1));
      checks.filter((c) => !story.outdated || story.outdated.includes(c.lineage_id)).forEach((c) => store.attest(p, key, c.lineage_id, 'PASS', c.kind === 'EVAL' ? 0.93 : null, 'No problem found.'));
      step(6);
    }
    store.bind(p, key, uri, fileFor(uri, story.title));
    if (story.state === 'SUBMITTED') return;
    step(3);
    store.move(p, key, 'EVALUATING');
    store.emit(p, 'task.evaluating', key);
    const due = checks.filter((c) => !story.outdated?.includes(c.lineage_id)).map((c) => c.lineage_id);
    if (story.state === 'EVALUATING') {
      due.slice(0, 1).forEach(report);
      return;
    }
    due.forEach(report);
    if (story.history && due[0]) report(due[0]);
  }
  step(2);

  if (reasons.length) {
    const stops = reasons.map((code): StopReason => ({ code, detail: code === 'AMBIGUITY_FLAGGED' ? (story.note ?? DETAIL[code]) : DETAIL[code] }));
    const attention = store.pause(p, key, stops);
    const task = p.tasks.find((t) => t.task_key === key);
    if (task && reasons.includes('AMBIGUITY_FLAGGED')) Object.assign(task, { ambiguity_flag: true, ambiguity_note: story.note ?? null });
    if (story.decision) {
      step(14);
      const { choice, override, comment } = story.decision;
      store.resolve(p.slug, attention, { decision: choice, override, comment, confirm: true });
    }
  } else if (story.state === 'DELIVERED') {
    store.grant(p, key, 'AUTO', null, null);
  }
}

const criterion = (id: string, kind: CriterionInput['kind'], text: string, extra: Partial<CriterionInput> = {}): CriterionInput => ({ id, kind, text, ...extra });
const score = { threshold: 0.9, band: 0.85 };

function billing(store: Store): void {
  const p = store.addProject('billing', 'Payments', 'Refund rules, limits and payouts');
  const policy = store.addRef(p, 'Refunds · Policy 4.2', '4.2', 'ref://billing/refund-policy-4.2.pdf',
    'Refund to the original payment method within thirty days. Ask a person about disputes over the regional limit.\n\nThe regional limit applies per order, not per item. A partial refund counts toward the limit from the day it is issued. Paper vouchers issued before 2024 may be redeemed once and are then retired.');
  const network = store.addRef(p, 'Card network rules · Disputes', '2026.2', 'https://docs.example.org/network/disputes/2026.2',
    'An answer to a dispute must reach the card network within ten days and must name the original payment.');
  const spec = store.addSpec(p, 'Refund rules');
  const tender: RequirementInput = { id: 'tender', title: 'Original payment method', body: 'Refund to the payment method the customer used.', refs: [policy], criteria: [criterion('tender', 'SPEC', 'The refund goes back to the original payment method')] };
  const voucher: RequirementInput = { id: 'voucher', title: 'Old paper vouchers', body: 'Redeem vouchers issued before 2024 once.', refs: [policy], criteria: [criterion('voucher', 'SPEC', 'A voucher can be used once, and never again')] };
  const cap = (edition: string): RequirementInput => ({
    id: 'cap', title: 'Refund limit', body: `Stop refunds above the regional limit. ${edition}`, refs: [policy, network],
    criteria: [
      criterion('cap', 'DETERMINISTIC', 'No refund is above the regional limit'),
      criterion('accuracy', 'EVAL', 'The refund answer agrees with the policy', score),
      criterion('signoff', 'HUMAN', 'A person signs off'),
    ],
  });
  store.addRevision(p, spec, 'Refund rules for card and voucher orders.', [tender, cap('Limit per item.'), voucher]);
  store.approveSpec('billing', spec, 1, 'First version');
  tell(store, p, { title: 'Check regional refund limits', state: 'NEEDS_ATTENTION', rev: 1, uri: 'billing://artifacts/refund-limits.json' }, 0);
  store.addRevision(p, spec, 'Refund rules for card and voucher orders. The limit now applies per order.', [tender, cap('Limit per order.'), voucher]);
  // The checks of task 1 all passed on revision 1. Approving revision 2 is what pauses it.
  store.approveSpec('billing', spec, 2, 'Limit applies per order');

  const settlement = store.addSpec(p, 'Daily payout report');
  store.addRevision(p, settlement, 'One file per day with everything that was paid out.', [
    { id: 'totals', title: 'Totals match the books', body: 'The total in the file equals the total in the books for that day.', refs: [network], criteria: [criterion('totals', 'DETERMINISTIC', 'The two totals are equal'), criterion('columns', 'SPEC', 'The columns follow the agreed template')] },
  ]);
  store.approveSpec('billing', settlement, 1, null);
  store.addWebhook(p, 'https://hooks.example.org/billing', ['attention.opened', 'grant.issued'], 'env:DELIVER_BILLING_HOOK');

  const stories: Story[] = [
    { title: 'Stop refunds over the limit', state: 'NEEDS_ATTENTION', reasons: ['GATE_FAILED'], results: { cap: 'FAIL' }, history: true, uri: 'billing://artifacts/refund-limit-rule.ts' },
    { title: 'Pay out large refunds', state: 'NEEDS_ATTENTION', reasons: ['LOW_RISK_REQUIRED'], risk: 'high', uri: 'billing://artifacts/large-refunds.csv' },
    { title: 'Explain partial refunds', state: 'NEEDS_ATTENTION', reasons: ['EVAL_BORDERLINE'], results: { accuracy: 'BORDERLINE' }, score: 0.87, uri: 'billing://artifacts/partial-refunds.md' },
    { title: 'Set midnight cutoff', state: 'NEEDS_ATTENTION', reasons: ['AMBIGUITY_FLAGGED', 'MISSING_EVIDENCE'], results: { cap: null }, note: 'Which midnight closes the day: the shop’s local time or London time?', uri: 'https://files.example.org/billing/midnight-cutoff.txt' },
    { title: 'Publish policy notes', state: 'DELIVERED', uri: 'billing://artifacts/policy-notes.pdf' },
    { title: 'Write the payout report', state: 'READY', spec: settlement, rev: 1, acs: ['totals', 'columns'] },
    { title: 'Check refund totals', state: 'READY', dependsOn: ['TASK-009'] },
    { title: 'Retire paper vouchers', state: 'IN_PROGRESS', acs: ['voucher'] },
    { title: 'Move disputed refunds', state: 'DELIVERED', reasons: ['GATE_FAILED'], results: { cap: 'FAIL' }, uri: 'billing://artifacts/disputed-refunds.xlsx', decision: { choice: 'APPROVE', override: true, comment: 'The two failing orders are test orders. Nobody was paid.' } },
    { title: 'Confirm refund wording', state: 'NEEDS_ATTENTION', reasons: ['HUMAN_CRITERION'], acs: ['tender', 'cap', 'accuracy', 'signoff'], uri: 'billing://artifacts/refund-wording.md' },
    { title: 'Attach card network receipts', state: 'NEEDS_ATTENTION', reasons: ['STALE_EVIDENCE'], outdated: ['cap'], uri: 'billing://artifacts/payouts/2026/12/card-network-receipts.checked.final.version-12.xlsx' },
    { title: 'Handle double payments', state: 'NEEDS_ATTENTION', reasons: ['AMBIGUITY_FLAGGED'], risk: 'medium', note: 'A customer clicks “Pay” twice. Do we show the first result again, or an error?' },
    { title: 'Draft the dispute letter', state: 'DRAFT' },
    { title: 'Send refund alerts', state: 'DISPATCHED' },
    { title: 'Import payment codes from the regional card networks and the voucher archive', state: 'SUBMITTED', uri: 'billing://artifacts/payment-codes.csv' },
    { title: 'Recheck partial refunds', state: 'EVALUATING', uri: 'billing://artifacts/partial-refund-totals.xlsx' },
    { title: 'Rebuild voucher archive', state: 'CANCELED', reasons: ['AMBIGUITY_FLAGGED'], note: 'The archive no longer exists.', decision: { choice: 'CANCEL', comment: 'The archive was deleted last year.' } },
    { title: 'Refund without a limit', state: 'REJECTED', reasons: ['LOW_RISK_REQUIRED'], risk: 'high', decision: { choice: 'REJECT', comment: 'The policy does not allow refunds without a limit.' } },
    { title: 'Sign off refund letters', state: 'DELIVERED', reasons: ['HUMAN_CRITERION'], acs: ['tender', 'accuracy', 'signoff'], uri: 'billing://artifacts/refund-letters.docx', decision: { choice: 'APPROVE', comment: 'Read and approved.' } },
  ];
  stories.forEach((story, i) => tell(store, p, story, i + 1));
  // One stored copy was edited after it was handed in, so it no longer fits its fingerprint.
  store.spoilFile('billing', 'TASK-011', 'within 10 working days', 'within 30 working days');

  store.addRevision(p, spec, 'Refund rules for card orders. The limit applies per order and per day. Vouchers are retired.', [tender, cap('Limit per order and per day.')]);
  store.emit(p, 'spec.updated', spec, { rev: 3, removed_req_key: 'REQ-006' }, { name: 'planner', source: 'mcp' });

  // Nearly all messages arrived. The newest two wait, one is on its way, one gave up.
  p.outbox.forEach((o, i) => {
    const fromEnd = p.outbox.length - 1 - i;
    if (fromEnd === 3) Object.assign(o, { status: 'DEAD', attempts: 6, last_error: 'The other system did not answer' });
    else if (fromEnd === 2) Object.assign(o, { status: 'DELIVERING', attempts: 1 });
    else if (fromEnd > 3) Object.assign(o, { status: 'SENT', attempts: 1, sent_at: o.created_at });
  });
}

function editorial(store: Store): void {
  const p = store.addProject('editorial', 'Publishing', 'Guides, captions and release notes');
  const style = store.addRef(p, 'House style · Spring', '2026.1', 'ref://editorial/house-style.pdf', 'Address the reader directly. Cite every comparison and get a sign-off before publication.');
  const spec = store.addSpec(p, 'Launch Guide');
  const reqs: RequirementInput[] = [
    { id: 'claims', title: 'Cited comparisons', body: 'Every comparison names its source.', refs: [style], criteria: [criterion('claims', 'SPEC', 'Each comparison has a citation'), criterion('links', 'DETERMINISTIC', 'No broken links')] },
    { id: 'tone', title: 'Tone and accuracy', body: 'Follow the house style.', refs: [style], criteria: [criterion('tone', 'EVAL', 'Tone and accuracy', score), criterion('signoff', 'HUMAN', 'A person signs off')] },
  ];
  store.addRevision(p, spec, 'The launch guide, first edition.', reqs);
  store.approveSpec('editorial', spec, 1, null);
  store.addRevision(p, spec, 'The launch guide, second edition.', reqs);
  store.approveSpec('editorial', spec, 2, 'Second edition');
  store.addWebhook(p, 'https://hooks.example.org/editorial', ['grant.issued', 'task.delivered'], 'env:DELIVER_EDITORIAL_HOOK');
  const machine = ['claims', 'links', 'tone'];
  const stories: Story[] = [
    { title: 'Check the comparisons', state: 'NEEDS_ATTENTION', reasons: ['HUMAN_CRITERION'], acs: [...machine, 'signoff'], uri: 'editorial://artifacts/comparisons.md' },
    { title: 'Publish launch guide', state: 'DELIVERED', acs: machine, uri: 'editorial://artifacts/launch-guide.docx' },
    { title: 'Proofread captions', state: 'READY', acs: machine },
    { title: 'Write chapter two', state: 'IN_PROGRESS', acs: machine },
    { title: 'Approve glossary', state: 'DELIVERED', acs: [...machine, 'signoff'], reasons: ['HUMAN_CRITERION'], uri: 'editorial://artifacts/glossary.docx', decision: { choice: 'APPROVE', comment: 'Read it twice. No objections.' } },
    { title: 'Publish the outline', state: 'DRAFT', acs: machine },
  ];
  stories.forEach((story, i) => tell(store, p, story, i));
  p.outbox.forEach((o) => Object.assign(o, { status: 'SENT', attempts: 1, sent_at: o.created_at }));
}

function emergency(store: Store): void {
  const p = store.addProject('emergency', 'Emergency plans', 'What to do when something breaks');
  const list = store.addRef(p, 'Handover checklist', '7', 'ref://emergency/handover-checklist.pdf', 'Name the person in charge, test the backup, and write down what changed before the next person takes over.');
  const spec = store.addSpec(p, 'Steps for each emergency');
  store.addRevision(p, spec, 'What to do, in which order, and who is in charge.', [
    { id: 'owner', title: 'Person in charge', body: 'Every plan names one person who is in charge.', refs: [list], criteria: [criterion('owner', 'SPEC', 'The plan names the person in charge'), criterion('checklist', 'DETERMINISTIC', 'Every step of the checklist is filled in')] },
  ]);
  store.approveSpec('emergency', spec, 1, null);
  store.addWebhook(p, 'https://hooks.example.org/emergency', ['*'], 'env:DELIVER_EMERGENCY_HOOK', false);
  const acs = ['owner', 'checklist'];
  const stories: Story[] = ['Restore lost files', 'Practise a power cut', 'Check the backup'].map((title, i): Story => ({ title, state: 'DELIVERED', rev: 1, acs, uri: `emergency://artifacts/plan-${i + 1}.docx` }));
  stories.push({ title: 'Change the person in charge', state: 'READY', rev: 1, acs }, { title: 'Write the phone list', state: 'IN_PROGRESS', rev: 1, acs });
  stories.forEach((story, i) => tell(store, p, story, i));
}

/** Adds 240 more tasks to billing, and enough specs, references and receipts to scroll through. */
function enlarge(store: Store): void {
  const p = store.project('billing');
  const verbs = ['Check', 'Correct', 'Compare', 'Describe', 'Copy', 'Sort', 'Count', 'Import'];
  const things = ['refund batch', 'payment code', 'dispute reply', 'limit exception', 'payout line', 'voucher record'];
  const shapes: Omit<Story, 'title'>[] = [
    { state: 'NEEDS_ATTENTION', reasons: ['GATE_FAILED'], results: { cap: 'FAIL' } }, { state: 'DELIVERED' },
    { state: 'NEEDS_ATTENTION', reasons: ['EVAL_BORDERLINE'], results: { accuracy: 'BORDERLINE' }, score: 0.88 }, { state: 'READY' },
    { state: 'NEEDS_ATTENTION', reasons: ['LOW_RISK_REQUIRED'], risk: 'high' }, { state: 'IN_PROGRESS' },
  ];
  for (let i = 0; i < 240; i += 1) {
    const shape = shapes[i % shapes.length];
    if (shape) tell(store, p, { ...shape, title: `${verbs[i % 8]} ${things[(i * 5) % 6]} ${i + 1}` }, i + 20);
  }
  for (let i = 0; i < 10; i += 1) {
    const ref = store.addRef(p, `Regional appendix ${i + 1}`, '1', `ref://billing/appendix-${i + 1}.pdf`, `Limits for region ${i + 1}.`);
    const key = store.addSpec(p, `Regional rules ${i + 1}`);
    store.addRevision(p, key, `Rules for region ${i + 1}.`, [{ id: `region-${i}`, title: `Region ${i + 1} limit`, body: 'Apply the regional limit.', refs: [ref], criteria: [criterion(`region-${i}`, 'SPEC', 'The regional limit applies')] }]);
    store.approveSpec('billing', key, 1, null, SYSTEM);
  }
}

export function seed(scenario: Scenario): Store {
  const store = new Store();
  if (scenario === 'empty-db') return store;
  store.clock = Date.now() - 26 * 60 * MINUTE;
  if (scenario === 'empty-project') store.addProject('billing', 'Payments', 'Refund rules, limits and payouts');
  else billing(store);
  editorial(store);
  emergency(store);
  if (scenario === 'large') enlarge(store);
  if (scenario === 'mismatch') for (const q of store.projects) for (const key of Object.keys(q.files)) store.spoilFile(q.slug, key, '\n\n\n', 'One more line.');
  // History must end in the past, however long the stories were.
  const over = store.clock - (Date.now() - 4 * MINUTE);
  if (over > 0) shift(store, -over);
  store.clock = null;
  return store;
}

function shift(store: Store, by: number): void {
  const move = <T extends string | null>(at: T): T => (at === null ? at : (new Date(Date.parse(at) + by).toISOString() as T));
  for (const p of store.projects) {
    p.events.forEach((e) => (e.created_at = move(e.created_at)));
    p.tasks.forEach((t) => Object.assign(t, { created_at: move(t.created_at), updated_at: move(t.updated_at) }));
    p.attention.forEach((a) => Object.assign(a, { created_at: move(a.created_at), resolved_at: move(a.resolved_at) }));
    Object.values(p.files).forEach((f) => (f.submitted_at = move(f.submitted_at)));
    p.attestations.forEach((a) => Object.assign(a, { created_at: move(a.created_at), voided_at: move(a.voided_at) }));
  }
}
