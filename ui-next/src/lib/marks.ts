import { ALPHABETS, MARKS } from './glossary.ts';
import type { MarkKind, TermId } from './glossary.ts';
import { plural } from './copy.ts';
import type { Token } from './highlight.ts';

/** A place where text looks different from what a program reads. */
export interface Mark {
  at: number;
  /** The characters themselves. */
  text: string;
  kind: MarkKind;
  count: number;
  /** What the mark means, in words. */
  title: string;
}
export interface Piece extends Token {
  mark?: Mark;
  /** Unmarked text after the last place that is marked, in a box of its own. */
  rest?: true;
}

/**
 * Characters that nobody can see: control characters, format characters, everything that Unicode
 * calls "default ignorable" (no width, fillers, variation selectors, tags), and the two separators
 * for lines and paragraphs. Not marked are a tab, a line break, the \r of a Windows line end, and the
 * one U+FE0F that asks for the coloured form of the picture before it.
 */
const UNSEEN = String.raw`[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]`;
const HIDDEN = new RegExp(String.raw`(?![\t\n]|\r(?:\n|$)|(?<=\p{Extended_Pictographic})\uFE0F)${UNSEEN}`, 'gu');
/** What a letter carries. Unicode counts some characters that nobody can see as accents too, such as
 *  U+034F and the variation selectors. Those never belong to a letter: they are marks of their own. */
const ACCENT = new RegExp(String.raw`^(?!${UNSEEN})\p{M}$`, 'u');
/** Those that change the reading direction. */
const TURNS = /^\p{Bidi_Control}$/u;
/** Letters, accents and digits in a row. A hidden character does not end a word. The letter of a
 *  written escape such as \n stands alone, so it is no part of the word after it. */
const WORD = /(?<=\\)[bfnrtv]|[\p{L}\p{M}\p{N}\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu;
const PLAIN = /^[\t\n\x20-\x7e]*$/;

/** Letters that are from another alphabet than most letters of their word. Only alphabets whose
 *  letters look alike count, so Chinese or Japanese beside Latin is not a mix. */
function strangers(word: string, at: number): Mark[] {
  const letters: { at: number; text: string; of: number; count: number }[] = [];
  const count = ALPHABETS.map(() => 0);
  let end = at;
  for (const text of word) {
    const of = ALPHABETS.findIndex(([, letter]) => letter.test(text));
    const last = letters.at(-1);
    const beside = last && last.at + last.text.length === end;
    if (of >= 0) {
      count[of]! += 1;
      if (beside && last.of === of) {
        last.text += text;
        last.count += 1;
      } else letters.push({ at: end, text, of, count: 1 });
    } else if (beside && ACCENT.test(text)) last.text += text;
    end += text.length;
  }
  if (count.filter(Boolean).length < 2) return [];
  // The first of the largest: at a tie Latin, which stands first in the list.
  const main = count.indexOf(Math.max(...count));
  return letters.filter((l) => l.of !== main).map((l) => ({ at: l.at, text: l.text, kind: 'letter', count: l.count, title: MARKS.letter.title(l.count, l.text, ALPHABETS[l.of]![0]) }));
}

/** In the order of the text. No two overlap: a hidden character is never part of a letter. */
export function findMarks(text: string): Mark[] {
  if (PLAIN.test(text)) return [];
  const found: Mark[] = [];
  for (const { 0: character, index: at } of text.matchAll(HIDDEN)) {
    const kind = TURNS.test(character) ? 'direction' : 'hidden';
    const last = found.at(-1);
    if (last?.kind === kind && last.at + last.text.length === at) {
      last.text += character;
      last.count += 1;
      last.title = MARKS[kind].title(last.count);
    } else found.push({ at, text: character, kind, count: 1, title: MARKS[kind].title(1) });
  }
  for (const { 0: word, index } of text.matchAll(WORD)) if (!PLAIN.test(word)) found.push(...strangers(word, index));
  return found.sort((a, b) => a.at - b.at);
}

/** So many places of one text are marked. Each is an element of its own, and a file of the largest
 *  size can have more than 100,000: then the page would stand still for many seconds. */
export const MOST = 5000;

/** Cuts the parts of one line at its marks. Every piece is cut from the line where the piece before it
 *  ended, so joined they are always the line. */
export function splitMarks(parts: Token[], most = MOST): Piece[] {
  const line = parts.map((p) => p.text).join('');
  const marks = findMarks(line).slice(0, most);
  if (!marks.length) return parts;
  const pieces: Piece[] = [];
  let at = 0;
  let part = 0;
  let partEnd = parts[0]!.text.length;
  const cut = (to: number, mark?: Mark): void => {
    while (at < to) {
      while (partEnd <= at) partEnd += parts[part += 1]!.text.length;
      // A mark stays whole, also when it reaches into the parts after this one.
      const end = mark ? to : Math.min(to, partEnd);
      const piece = { text: line.slice(at, end), paint: parts[part]!.paint };
      pieces.push(mark ? { ...piece, mark } : piece);
      at = end;
    }
  };
  for (const mark of marks) {
    cut(mark.at);
    cut(mark.at + mark.text.length, mark);
  }
  cut(line.length);
  return pieces;
}

/** A browser needs many seconds for one line of 100,000 characters when control characters are left in
 *  it, and next to nothing for the same text in boxes of this size. Never cuts a pair in two. */
const inBoxes = (piece: Piece): Piece[] =>
  piece.mark || piece.text.length <= 1000 ? [piece] : (piece.text.match(/[^]{1,1000}/gu) ?? []).map((text) => ({ text, paint: piece.paint, rest: true }));

/** The same for all lines of a text. The first places are marked, and `marksText` says so. */
export function splitLines(lines: Token[][]): Piece[][] {
  let left = MOST;
  return lines.map((line) => {
    const pieces: Piece[] = left ? splitMarks(line, left) : line;
    for (const p of pieces) if (p.mark) left -= 1;
    return left ? pieces : pieces.flatMap(inBoxes);
  });
}

const many = (n: number, one: string, more?: string): string => plural(n, one, more).replace(String(n), n.toLocaleString());

/** How many marks a text has, in which lines, and the words that explain them. `only` is set when not
 *  all of them are marked. Null without any. */
export function marksText(text: string): { what: string; where: string; only: string; kinds: TermId[] } | null {
  if (PLAIN.test(text)) return null;
  const lines = text.replace(/\n$/, '').split('\n');
  let hidden = 0;
  let letters = 0;
  let places = 0;
  const at: number[] = [];
  lines.forEach((line, i) => {
    const marks = findMarks(line);
    places += marks.length;
    if (marks.length) at.push(i + 1);
    for (const m of marks) if (m.kind === 'letter') letters += m.count; else hidden += m.count;
  });
  if (!at.length) return null;
  const few = at.length > 3 ? [at.slice(0, 3).join(', '), `${(at.length - 3).toLocaleString()} more`] : [at.slice(0, -1).join(', '), String(at.at(-1))];
  return {
    what: [hidden && many(hidden, 'hidden character'), letters && many(letters, 'letter from another alphabet', 'letters from another alphabet')].filter(Boolean).join(' and '),
    where: lines.length === 1 ? '' : `${at.length === 1 ? 'in line' : 'in lines'} ${few.filter(Boolean).join(' and ')}`,
    only: places > MOST ? `Only the first ${MOST.toLocaleString()} places are marked` : '',
    kinds: [...(hidden ? ['hidden' as const] : []), ...(letters ? ['alphabet' as const] : [])],
  };
}
