import { expect, test } from '@playwright/test';
import { tokenize } from '../../src/lib/highlight.ts';
import type { Language } from '../../src/lib/highlight.ts';
import { MOST, findMarks, marksText, splitLines, splitMarks } from '../../src/lib/marks.ts';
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
test('a hidden character inside a word is a mark of its own and never a part of a letter', () => {
  for (const c of ['\u034f', '\ufe0f', '\u{e0100}', '\u200b', '\u200d', '\u2060', '\u202e', '\u{e0041}', '\u3164', '\u180b']) {
    const kind = c === '\u202e' ? 'direction' : 'hidden';
    expect(kinds(`p\u0430${c}\u0430yee`), code(c.codePointAt(0)!)).toEqual(['letter:\u0430', `${kind}:${c}`, 'letter:\u0430']);
  }
  // An accent belongs to its letter, unless something hidden stands between them.
  expect(kinds('p\u0430\u0301yee')).toEqual(['letter:\u0430\u0301']);
  expect(kinds('p\u0430\u034f\u0301yee')).toEqual(['letter:\u0430', 'hidden:\u034f']);
});
test('for any text, what is shown is the text: no character is lost, doubled or moved', () => {
  const alphabet = [
    'a', 'p', 'n', 'Z', '7', ' ', '_', '"', "'", '\\', '/', '-', '#', ':', '\t', '\n', '\r', '\r\n', '\u2028', '\u2029', '\0', '\x1b', '\x85', '\u0430', '\u0440', '\u03bf', '\u0585', '\u13aa', '\u05d0', '\u0627', '\u63a5',
    '\u0301', '\u0338', '\u034f', '\ufe0e', '\ufe0f', '\u{e0100}', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\xad', '\u3164', '\u115f', '\u180b', '\u202a', '\u202e', '\u202c', '\u2066', '\u2069', '\u200f', '\u061c',
    '\u{e0001}', '\u{e0041}', '\u{e007f}', '\u{1f600}', '\u26a0', '\u{1f468}\u200d\u{1f4bb}', '\u{1d41a}', '\ud83d', '\ude00',
  ];
  // The same texts every time.
  let seed = 20261224;
  const next = (n: number): number => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return seed % n;
  };
  const texts = ['p\u0430\u034F\u0430yee', '\u0430\u034f', '\u034f\u0430b', '"p\u0430\u034f": "\u0430\u200dyee"', '\ufe0f\ufe0f\u0430a\ufe0f'];
  for (let i = 0; i < 6000; i += 1) texts.push(Array.from({ length: 1 + next(24) }, () => alphabet[next(alphabet.length)]).join(''));
  const wrong: string[] = [];
  for (const text of texts) {
    for (const language of ['json', 'code', 'text', 'plain'] satisfies Language[]) {
      const shown = tokenize(text, language).map((line) => splitMarks(line).map((t) => t.text).join('')).join('\n');
      if (shown !== text.replace(/\n$/, '')) wrong.push(`${language}: ${JSON.stringify(text)}`);
    }
    let end = 0;
    for (const m of findMarks(text)) {
      if (m.at < end || !m.text || text.slice(m.at, m.at + m.text.length) !== m.text) wrong.push(`marks of ${JSON.stringify(text)}`);
      if (m.kind === 'letter' && /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(m.text)) wrong.push(`hidden in a letter: ${JSON.stringify(text)}`);
      end = m.at + m.text.length;
    }
  }
  expect(wrong.slice(0, 5)).toEqual([]);
});
test('only the first places of a text are marked, and the rest of it stays exact', () => {
  const texts = ['a\u0001'.repeat(130000), 'a\u200b\n'.repeat(9000), `${'a\u200b'.repeat(5001)}${'b\u{1f600}'.repeat(5000)}\nend`];
  for (const text of texts) {
    const lines = splitLines(tokenize(text, 'plain'));
    expect(lines.map((l) => l.map((p) => p.text).join('')).join('\n') === text.replace(/\n$/, '')).toBe(true);
    expect(lines.flat().filter((p) => p.mark)).toHaveLength(MOST);
    expect(lines.flat().every((p) => p.mark || p.text.length <= 2000)).toBe(true);
    expect(lines.flat().some((p) => /^[\udc00-\udfff]|[\ud800-\udbff]$/.test(p.text))).toBe(false);
    expect(marksText(text)!.only).toBe('Only the first 5,000 places are marked');
  }
  expect(marksText('a\u200b'.repeat(MOST))!.only).toBe('');
});
test('a sentence says how many there are and where', () => {
  expect(marksText(LOOKS_DIFFERENT)).toEqual({ what: '3 hidden characters and 1 letter from another alphabet', where: 'in lines 2, 5, 8 and 1 more', only: '', kinds: ['hidden', 'alphabet'] });
  expect(marksText('a\u200b')).toEqual({ what: '1 hidden character', where: '', only: '', kinds: ['hidden'] });
  expect(marksText('a\nb\u200b\n')).toEqual({ what: '1 hidden character', where: 'in line 2', only: '', kinds: ['hidden'] });
  expect(marksText('a\nb')).toBeNull();
});
