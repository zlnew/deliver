import { marksIn } from './marks.ts';
import type { Marks } from './marks.ts';
import { cutPages } from './pages.ts';
import type { Page } from './pages.ts';
import type { SubmittedFile, WholeFile } from './types.ts';

/** A longer text starts with this many lines. */
const FOLD = 12;
/** How much of a file somebody asked for: the start, all that came with the review, or the whole. */
export type Shown = 'start' | 'part' | 'all';

/** Like the server counts them (REST contract §6.3): a line break at the end starts no new line. */
export const linesOf = (text: string): string[] => text.replace(/\n$/, '').split('\n');

export interface Text {
  lines: string[];
  marks: Marks | null;
  /** The pages of the first lines, and of all of them. The same when there is nothing to fold. */
  start: Page[];
  all: Page[];
  foldable: boolean;
}
/** The file, the line beside the decision and the decision window ask for the same few texts. */
const known = new Map<string, Text>();
export function lookAt(text: string): Text {
  const found = known.get(text);
  if (found) return found;
  const lines = linesOf(text);
  const foldable = lines.length > FOLD + 2;
  const all = cutPages(lines);
  const looked = { lines, marks: marksIn(lines), all, start: foldable ? cutPages(lines.slice(0, FOLD)) : all, foldable };
  known.set(text, looked);
  if (known.size > 4) known.delete(known.keys().next().value!);
  return looked;
}
/** At the end of a session or with another project, like every other private answer. */
export const forgetTexts = (): void => known.clear();
/** The page on the screen. A folded text has only its first. */
export function pageAt({ start, all, foldable }: Text, open: boolean, page: number): Page {
  return foldable && !open ? start[0]! : all[Math.min(page, all.length - 1)]!;
}

/** What of the file is on the screen now. The whole counts only when it is the copy that the review
 *  compared, so a late or a changed answer can never pass for it. */
export function previewOf(file: SubmittedFile, shown: Shown, page: number, whole?: WholeFile) {
  const text = shown === 'all' && whole?.content_hash === file.content_hash ? whole!.text : (file.text ?? '');
  const look = lookAt(text);
  const here = look.lines.length;
  const total = Math.max(here, file.lines ?? 0);
  const cut = here < total;
  const on = pageAt(look, shown !== 'start', page);
  return {
    text, here, total, cut, on, marks: look.marks,
    /** All of it is on the screen at once. */
    complete: !cut && !on.part && on.from === 0 && on.to === total,
    /** Nothing is left to load or to unfold: the rest is on other pages. */
    open: !cut && (shown !== 'start' || !look.foldable),
  };
}
