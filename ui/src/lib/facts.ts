import { DECIDED, VOID_LABEL, dateTime, fileName, label } from './copy.ts';
import type { TermId } from './glossary.ts';
import type { Decision, DeliverEvent, Source, StopReason, VoidReason } from './types.ts';

/** One labelled row. `address` and `hash` can be copied; a hash shows its two ends only. */
export interface Fact {
  name: string;
  text?: string;
  /** The text comes from an agent: whatever looks different from what a program reads gets a mark. */
  marked?: boolean;
  /** A number such as TASK-002, shown after the text. */
  key?: string;
  stamp?: string;
  address?: string;
  /** Completes "Copy …" when the name of the row does not. */
  copies?: string;
  /** The address is a web page. Only then it may become a link. */
  open?: boolean;
  hash?: string;
  note?: string;
  term?: TermId;
}
/** Titles by number, for tasks, specs and references alike. */
export type Titles = Map<string, string>;

export const VIA: Record<Source, string> = { cli: 'with a typed command', mcp: 'an agent', http: 'another system', web: 'in this app', system: 'by itself' };
export const who = (name: string, via: Source): string => `${name === 'you' ? 'You' : name === 'system' ? 'Deliver' : name}, ${VIA[via]}`;
export const reasonList = (reasons: StopReason[]): string => reasons.map((r) => label(r.code)).join(', ');

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

/** The thing an event is about: a review or a receipt still names its task. */
export function aboutOf(e: DeliverEvent, titles: Titles): string {
  const direct = titles.get(e.entity_key);
  const task = text(e.payload['task_key']);
  return direct ?? (task ? titles.get(task) : undefined) ?? text(e.payload['name']) ?? text(e.payload['title']) ?? '';
}
/** An event as rows. A field that is not known here is left out; the exact record has all of them. */
export function eventFacts(e: DeliverEvent, titles: Titles): Fact[] {
  const p = e.payload;
  const about = aboutOf(e, titles);
  const isKey = /^[A-Z]+-\d+$/.test(e.entity_key);
  const facts: Fact[] = [
    { name: 'What happened', text: label(e.type) },
    ...(about || isKey ? [{ name: 'About', text: about, ...(isKey ? { key: e.entity_key } : {}) }] : []),
    { name: 'Done by', text: who(e.actor, e.source) },
    { name: 'Time', text: dateTime(e.created_at) },
  ];
  const add = (name: string, value: string | null, extra: Partial<Fact> = {}): void => {
    if (value) facts.push({ name, text: value, ...extra });
  };
  const task = text(p['task_key']);
  if (task && task !== e.entity_key) add('Task', titles.get(task) ?? ' ', { key: task });
  const spec = text(p['spec_key']);
  if (spec) add('Spec', titles.get(spec) ?? ' ', { key: spec });
  add('Version', text(p['rev']) ?? text(p['version']));
  const status = text(p['status']);
  if (status) facts.push({ name: 'Result', stamp: status });
  const why = text(p['void_reason']);
  if (why) add('Why', VOID_LABEL[why as VoidReason] ?? label(why));
  const decision = text(p['decision']);
  if (decision) add('Decision', p['override'] === true ? 'Approved anyway' : (DECIDED[decision as Decision] ?? label(decision)));
  const mode = text(p['mode']);
  if (mode) add('Approval', label(mode));
  const reasons = p['reasons'] ?? p['override_reasons_json'];
  if (Array.isArray(reasons) && reasons.length) add(p['reasons'] ? 'Why it stopped' : 'Open points', reasonList(reasons as StopReason[]));
  add('Reason', text(p['reason']));
  add('Note', text(p['note']));
  if (typeof p['queued'] === 'number') add('Messages sent', String(p['queued']));
  const file = text(p['artifact_uri']);
  if (file) add('File', fileName(file));
  const url = text(p['url']);
  if (url) facts.push({ name: 'Sent to', address: url });
  add('What the agent says it did', text(p['summary']));
  const hash = text(p['artifact_hash']);
  if (hash) facts.push({ name: 'Fingerprint of the file', hash, term: 'fingerprint' });
  return facts;
}
