import type { Token } from './highlight.ts';

type MarkKind = 'direction' | 'hidden' | 'letter';
export const MARKS = {
  direction: { word: 'direction', title: (n: number): string => (n === 1 ? 'Hidden character that changes the reading direction' : `${n} hidden characters that change the reading direction`) },
  hidden: { word: 'hidden', title: (n: number): string => (n === 1 ? 'Hidden character' : `${n} hidden characters`) },
  letter: { word: '', title: (n: number, letters: string, alphabet: string): string => `The ${n === 1 ? 'letter' : 'letters'} “${letters.length > 40 ? `${letters.slice(0, 40)}…` : letters}” ${n === 1 ? 'is' : 'are'} from another alphabet: ${alphabet}` },
} as const;
/** Alphabets with letters that look alike. */
const ALPHABETS: [name: string, letter: RegExp][] = [
  ['Latin', /\p{Script=Latin}/u], ['Greek', /\p{Script=Greek}/u], ['Cyrillic', /\p{Script=Cyrillic}/u], ['Armenian', /\p{Script=Armenian}/u], ['Cherokee', /\p{Script=Cherokee}/u],
];

/** A place where text looks different from what a program reads. */
export interface Mark {
  at: number;
  /** The characters themselves. */
  text: string;
  kind: MarkKind;
  count: number;
  /** What the mark means, in words. */
  title: string;
  /** The other alphabet, for a letter. */
  of?: string;
}
export interface Piece extends Token {
  mark?: Mark;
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

const letterMark = (at: number, text: string, count: number, of: string): Mark => ({ at, text, kind: 'letter', count, title: MARKS.letter.title(count, text, of), of });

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
  return letters.filter((l) => l.of !== main).map((l) => letterMark(l.at, l.text, l.count, ALPHABETS[l.of]![0]));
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

/** Cuts the parts of one line at its marks. Every piece is cut from the line where the piece before it
 *  ended, so joined they are always the line. */
export function splitMarks(parts: Token[]): Piece[] {
  const line = parts.map((p) => p.text).join('');
  const marks = findMarks(line);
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

/** A part of a line that is cut already. A mark at the edge is cut too, and says how much of it is here. */
export function cutPieces(pieces: Piece[], start: number, end: number): Piece[] {
  let at = 0;
  return pieces.flatMap((piece) => {
    const from = Math.max(start - at, 0);
    const to = Math.min(end - at, piece.text.length);
    at += piece.text.length;
    if (from >= to) return [];
    const { mark } = piece;
    if (from === 0 && to === piece.text.length) return [piece];
    const text = piece.text.slice(from, to);
    if (!mark) return [{ ...piece, text }];
    const place = mark.at + from;
    if (mark.kind === 'letter') {
      // Accents alone are no letter. Theirs is marked where it stands.
      if (!/\p{L}/u.test(text)) return [{ text, paint: piece.paint }];
      const letter = ALPHABETS.find(([name]) => name === mark.of)![1];
      return [{ ...piece, text, mark: letterMark(place, text, [...text].filter((c) => letter.test(c)).length, mark.of!) }];
    }
    const count = [...text].length;
    return [{ ...piece, text, mark: { ...mark, at: place, text, count, title: MARKS[mark.kind].title(count) } }];
  });
}

interface Found {
  /** How many and of what kind, in words. */
  what: string;
  /** In which lines. Empty for a text of one line. */
  where: string;
}
/** The marks of a text. Those that change the reading direction are the most dangerous ones, so they
 *  are counted and placed apart: no number of others can hide them. */
export interface Marks {
  turns: Found | null;
  others: Found | null;
}
const many = (n: number, one: string, more: string): string => `${n.toLocaleString()} ${n === 1 ? one : more}`;
function inLines(at: number[], lines: number): string {
  if (lines === 1) return '';
  const names = at.slice(0, at.length > 3 ? 3 : -1).map((n) => n.toLocaleString()).join(', ');
  const last = (at.length > 3 ? `${(at.length - 3).toLocaleString()} more` : at.at(-1)!.toLocaleString());
  return `, in ${at.length === 1 ? 'line' : 'lines'} ${names ? `${names} and ` : ''}${last}`;
}

export function marksIn(lines: string[]): Marks | null {
  const count = { direction: 0, hidden: 0, letter: 0 };
  const turnsAt: number[] = [];
  const othersAt: number[] = [];
  lines.forEach((line, i) => {
    for (const { kind, count: n } of findMarks(line)) {
      count[kind] += n;
      const at = kind === 'direction' ? turnsAt : othersAt;
      if (at.at(-1) !== i + 1) at.push(i + 1);
    }
  });
  const { direction, hidden, letter } = count;
  if (!direction && !hidden && !letter) return null;
  const other = direction ? 'other hidden character' : 'hidden character';
  return {
    turns: direction ? { what: many(direction, 'hidden character that changes the reading direction', 'hidden characters that change the reading direction'), where: inLines(turnsAt, lines.length) } : null,
    others: hidden || letter ? {
      what: [hidden && many(hidden, other, `${other}s`), letter && many(letter, 'letter from another alphabet', 'letters from another alphabet')].filter(Boolean).join(' and '),
      where: inLines(othersAt, lines.length),
    } : null,
  };
}
/** `it` and `again` begin the sentences: "This file has", "It also has". */
export const marksText = ({ turns, others }: Marks, it: string, again: string, allPlaces = true): string => [
  turns && `${it} ${turns.what}${turns.where}.`,
  others && `${turns ? again : it} ${others.what}${allPlaces ? others.where : ''}.`,
].filter(Boolean).join(' ');
