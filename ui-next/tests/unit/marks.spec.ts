import { expect, test } from '@playwright/test';
import { tokenize } from '../../src/lib/highlight.ts';
import type { Language } from '../../src/lib/highlight.ts';
import { findMarks, marksText, splitMarks } from '../../src/lib/marks.ts';
import { LOOKS_DIFFERENT } from '../node.mjs';

const kinds = (text: string): string[] => findMarks(text).map((m) => `${m.kind}:${m.text}`);
const code = (n: number): string => `U+${n.toString(16)}`;
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('every direction character is marked as one', () => {
  for (const n of [0x61c, 0x200e, 0x200f, ...range(0x202a, 0x202e), ...range(0x2066, 0x2069)]) {
    expect(kinds(`a${String.fromCodePoint(n)}b`), code(n)).toEqual([`direction:${String.fromCodePoint(n)}`]);
  }
});
test('every other character without a picture of its own is marked as hidden', () => {
  const hidden = [
    ...range(0, 8), 0xb, 0xc, ...range(0xe, 0x1f), ...range(0x7f, 0x9f), 0xad, 0x34f, 0x115f, 0x1160, 0x17b4, 0x17b5, ...range(0x180b, 0x180f), 0x200b, 0x200c, 0x200d,
    0x2028, 0x2029, ...range(0x2060, 0x2064), ...range(0x206a, 0x206f), 0x3164, ...range(0xfe00, 0xfe0f), 0xfeff, 0xffa0, 0xfff9, 0xfffa, 0xfffb, 0xe0001, 0xe0041, 0xe007f, 0xe0100,
  ];
  for (const n of hidden) expect(kinds(`a${String.fromCodePoint(n)}b`), code(n)).toEqual([`hidden:${String.fromCodePoint(n)}`]);
});
test('ordinary text has no marks, whatever its language', () => {
  for (const text of ['', 'const a = "b";\t// c', 'über naïve Ångström', 'e\u0301', 'Это правило', 'שלום עולם', 'مرحبا', '接口API文档 Tシャツ', 'refund_лимит', 'a line of a Windows file\r', '5 \u00b5m', 'done \u26a0\ufe0f']) {
    expect(kinds(text), text).toEqual([]);
  }
  // Only at the end of a line, and only right after a picture.
  expect(kinds('a\rb')).toEqual(['hidden:\r']);
  expect(kinds('1\ufe0f')).toEqual(['hidden:\ufe0f']);
});
test('characters in a row share one mark that counts them', () => {
  const [mark] = findMarks(`a${'\u{e0041}'.repeat(40)}`);
  expect(mark).toMatchObject({ kind: 'hidden', count: 40, title: '40 hidden characters' });
});
test('a letter is marked only when its word mixes alphabets: the ones that are fewer, and at a tie the ones that are not Latin', () => {
  expect(kinds('the p\u0430yee')).toEqual(['letter:\u0430']);
  expect(kinds('\u0440\u0430ypal')).toEqual(['letter:\u0440\u0430']);
  expect(kinds('прaвило')).toEqual(['letter:a']);
  expect(kinds('\u03bfk')).toEqual(['letter:\u03bf']);
  expect(findMarks('p\u0430yee')[0]?.title).toBe('The letter “\u0430” is from another alphabet: Cyrillic');
  // A hidden character does not cut a word in two.
  expect(kinds('p\u200b\u0430yee')).toEqual(['hidden:\u200b', 'letter:\u0430']);
  // The n of a written line break is not a part of the word after it. Other letters are.
  expect(kinds('"Статус\\nСтатус"')).toEqual([]);
  expect(kinds('C:\\\u0430dmin')).toEqual(['letter:\u0430']);
});
test('colouring and marking never lose or change a character', () => {
  const nasty = [LOOKS_DIFFERENT, '\ufeff# Title\r\n- a "b"\r\n', '- before\u2028after', '"a\u2028": 1, \u{1f600}\u{e0041}x', '// a\u2029b()', 'last \ufeff', 'a\n\n\n', 'a\rb', 'let \u0430b = `\u202e`'];
  for (const text of nasty) for (const language of ['json', 'code', 'text', 'plain'] satisfies Language[]) {
    const lines = tokenize(text, language).map((line) => splitMarks(line).map((t) => t.text).join(''));
    expect(lines.join('\n'), `${language}: ${JSON.stringify(text.slice(0, 40))}`).toBe(text.replace(/\n$/, ''));
    // No half of a character, which is what a surrogate alone is.
    expect(tokenize(text, language).flat().filter((part) => /\p{Surrogate}/u.test(part.text))).toEqual([]);
  }
});
test('a sentence says how many there are and where', () => {
  expect(marksText(LOOKS_DIFFERENT)).toEqual({ what: '3 hidden characters and 1 letter from another alphabet', where: 'in lines 2, 5, 8 and 1 more', kinds: ['hidden', 'alphabet'] });
  expect(marksText('a\u200b')).toEqual({ what: '1 hidden character', where: '', kinds: ['hidden'] });
  expect(marksText('a\nb\u200b\n')).toEqual({ what: '1 hidden character', where: 'in line 2', kinds: ['hidden'] });
  expect(marksText('a\nb')).toBeNull();
});
