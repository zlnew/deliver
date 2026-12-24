import { marksText } from './marks.ts';
import type { SubmittedFile, WholeFile } from './types.ts';

/** A longer text starts with this many lines. */
const FOLD = 12;
/** How much of a file somebody asked for: the start, all that came with the review, or the whole. */
export type Shown = 'start' | 'part' | 'all';

/** Like the server counts them (REST contract §6.3): a line break at the end starts no new line. */
export const linesOf = (text: string): string[] => text.replace(/\n$/, '').split('\n');
/** Lines on the screen while the rest is folded away. The same as all of them for a short text. */
export const folded = (lines: number): number => (lines > FOLD + 2 ? FOLD : lines);

/** What of the file is on the screen now. The whole counts only when it is the copy that the review
 *  compared, so a late or a changed answer can never pass for it. */
export function previewOf(file: SubmittedFile, shown: Shown, whole?: WholeFile) {
  const text = shown === 'all' && whole?.content_hash === file.content_hash ? whole!.text : (file.text ?? '');
  const here = linesOf(text).length;
  const total = Math.max(here, file.lines ?? 0);
  return { text, here, total, cut: here < total, visible: shown === 'start' ? folded(here) : here, marks: marksText(text) };
}
