import { tick } from 'svelte';
import { MediaQuery } from 'svelte/reactivity';
import type { ResolveBody } from './api.ts';
import type { TermId } from './glossary.ts';

export const desktop = new MediaQuery('(min-width: 1024px)');

export interface Toast {
  id: number;
  text: string;
  tone: 'ok' | 'bad';
}
/** Results of actions. Success leaves by itself; a problem stays until it is dismissed. */
class Toasts {
  list = $state<Toast[]>([]);
  #next = 1;
  show(text: string, tone: Toast['tone'] = 'ok'): void {
    const id = this.#next++;
    this.list = [...this.list.slice(-1), { id, text, tone }];
    if (tone === 'ok') setTimeout(() => this.dismiss(id), 6000);
  }
  dismiss(id: number): void {
    this.list = this.list.filter((t) => t.id !== id);
  }
}
export const toasts = new Toasts();

/** Decisions that were sent without an answer. Memory only: a comment is private. */
export interface PendingDecision {
  slug: string;
  attentionKey: string;
  taskKey: string;
  /** Name of the task, for the banner. */
  title: string;
  /** The file that the person decided about. */
  artifactHash: string | null;
  body: ResolveBody;
  idempotencyKey: string;
}
class PendingDecisions {
  list = $state.raw<PendingDecision[]>([]);
  add(p: PendingDecision): void {
    this.list = [...this.list.filter((x) => x.attentionKey !== p.attentionKey || x.slug !== p.slug), p];
  }
  remove(p: PendingDecision): void {
    this.list = this.list.filter((x) => x !== p);
  }
  clear(): void {
    this.list = [];
  }
}
export const pendingDecisions = new PendingDecisions();

/** Notes from a decision that closed because its file changed. Memory only, like the above. */
export const notes = new Map<string, string>();
export const noteKey = (slug: string, attentionKey: string): string => `${slug}/${attentionKey}`;

const GUIDE_KEY = 'deliver.guide';
/** The first-run guide opens by itself once per browser. Help can always open it again. */
export const guide = {
  get seen(): boolean {
    try {
      return localStorage.getItem(GUIDE_KEY) !== null;
    } catch {
      // Storage is blocked: better no guide than one on every visit.
      return true;
    }
  },
  done(): void {
    try {
      localStorage.setItem(GUIDE_KEY, 'seen');
    } catch {
      // Nothing to remember it with.
    }
  },
};

/** Which app-wide dialog is open. View dialogs belong to their view. */
class Overlay {
  current = $state<'projects' | 'connection' | 'help' | 'guide' | null>(null);
  /** Word that Help should show first. */
  term = $state<TermId | null>(null);
  help(term: TermId | null = null): void {
    this.term = term;
    this.current = 'help';
  }
}
export const overlay = new Overlay();

/** Moves focus after the DOM has settled, without scrolling the page. */
export async function focusOn(...selectors: string[]): Promise<void> {
  await tick();
  for (const selector of selectors) {
    const el = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => !e.closest('[inert]'));
    if (el) {
      el.focus({ preventScroll: true });
      return;
    }
  }
}
/** Brings the text of the submitted file into view, with the focus on what it is. A window that is
 *  still closing keeps the page behind it out of reach, so this waits for it. */
export async function showFile(): Promise<void> {
  await tick();
  while (document.querySelector('dialog[open]')) await new Promise(requestAnimationFrame);
  await tick();
  const caption = [...document.querySelectorAll<HTMLElement>('.file figcaption')].find((e) => !e.closest('[inert]'));
  const section = caption?.closest('details');
  if (section) section.open = true;
  await focusOn('.file figcaption [tabindex="-1"]');
  caption?.scrollIntoView({ block: 'start' });
}
export const PAGE_HEADING = 'main h1';

/** Picks the row a wide screen opens by itself: the first one, and then the same one for as long as
 *  it exists. A more urgent item arriving must not swap the page somebody is reading. */
export function keepFirst(): (keys: string[]) => string | null {
  let current: string | null = null;
  return (keys) => {
    if (current === null || !keys.includes(current)) current = keys[0] ?? null;
    return current;
  };
}
