import { paintLine } from './highlight.ts';
import type { Language } from './highlight.ts';
import { cutPieces, splitMarks } from './marks.ts';
import type { Piece } from './marks.ts';

/**
 * A page is what is drawn of a text at once. A file of the largest size can have 262,144 lines, or one
 * line of as many characters, and a browser would stand still for many seconds with either. So a page
 * has an end in both ways, and everything on it can be marked: no limit on the marks is needed.
 */
export const PAGE_LINES = 500;
export const PAGE_CHARACTERS = 20_000;

/** Lines `from` to `to`, counted from 0, without `to`. A line that is too long for one page has pages
 *  of its own, each with one part of it. */
export interface Page {
  from: number;
  to: number;
  part?: { n: number; of: number; start: number; end: number };
}

/** Together the pages are the text: each begins where the one before it ends. */
export function cutPages(lines: string[]): Page[] {
  const pages: Page[] = [];
  let from = 0;
  let size = 0;
  const end = (to: number): void => {
    if (to > from) pages.push({ from, to });
    from = to;
    size = 0;
  };
  lines.forEach((line, i) => {
    if (line.length > PAGE_CHARACTERS) {
      end(i);
      const cuts = [0];
      while (cuts.at(-1)! < line.length) {
        const next = Math.min(cuts.at(-1)! + PAGE_CHARACTERS, line.length);
        // Never between the two halves of one character.
        cuts.push(/^[\udc00-\udfff]/.test(line.slice(next, next + 1)) && /[\ud800-\udbff]$/.test(line.slice(next - 1, next)) ? next + 1 : next);
      }
      const of = cuts.length - 1;
      for (let n = 1; n <= of; n += 1) pages.push({ from: i, to: i + 1, part: { n, of, start: cuts[n - 1]!, end: cuts[n]! } });
      from = i + 1;
      return;
    }
    if (i - from === PAGE_LINES || size + line.length > PAGE_CHARACTERS) end(i);
    size += line.length + 1;
  });
  end(lines.length);
  return pages;
}

/** The lines of one page, coloured and marked. A long line is looked at as a whole and then cut, so a
 *  word that goes on in the next part is judged as one word. */
export function drawPage(lines: string[], { from, to, part }: Page, language: Language): Piece[][] {
  const rows = lines.slice(from, to).map((line) => splitMarks(paintLine(line, language)));
  return part ? rows.map((row) => cutPieces(row, part.start, part.end)) : rows;
}

const n = (value: number): string => value.toLocaleString();
/** Where a page is in the file. */
export const placeOf = ({ from, to, part }: Page, total: number): string =>
  part ? `Line ${n(from + 1)} of ${n(total)}, part ${n(part.n)} of ${n(part.of)}`
    : to - from === 1 ? `Line ${n(to)} of ${n(total)}` : `Lines ${n(from + 1)} to ${n(to)} of ${n(total)}`;
/** The same beside a decision, where it says that the rest is not on the screen. */
export const onlyPart = ({ from, to, part }: Page, total: number): string =>
  part ? `Only part ${n(part.n)} of ${n(part.of)} of line ${n(from + 1)} is shown.${total > 1 ? ` The file has ${n(total)} lines.` : ''}`
    : to - from === 1 ? `Only line ${n(to)} of ${n(total)} is shown.`
      : from === 0 ? `Only the first ${n(to)} of ${n(total)} lines are shown.` : `Only lines ${n(from + 1)} to ${n(to)} of ${n(total)} are shown.`;
