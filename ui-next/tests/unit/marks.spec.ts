import { expect, test } from '@playwright/test';
import { paintLine } from '../../src/lib/highlight.ts';
import type { Language } from '../../src/lib/highlight.ts';
import { cutPieces, findMarks, marksIn, marksText, splitMarks } from '../../src/lib/marks.ts';
import { PAGE_CHARACTERS, PAGE_LINES, cutPages, drawPage, onlyPart, placeOf } from '../../src/lib/pages.ts';
import { linesOf } from '../../src/lib/preview.ts';
import { LOOKS_DIFFERENT } from '../node.mjs';

const tokenize = (text: string, language: Language) => linesOf(text).map((line) => paintLine(line, language));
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
test('the pages of a text are the text, each is small, and every mark is on one', () => {
  // Many texts of the largest size, each drawn completely.
  test.slow();
  const texts = [
    '', 'a', '\n', '\n'.repeat(262144), 'a\n'.repeat(131072), 'a\u0001'.repeat(131072), 'a\u202e'.repeat(65536), '\u200b'.repeat(87000), 'a\u200b\n'.repeat(9000),
    `${'a\u200b'.repeat(5001)}${'b\u{1f600}'.repeat(25000)}\nend`, `x${'\u{1f600}'.repeat(30000)}`, `${'x'.repeat(PAGE_CHARACTERS - 1)}p\u0430yee`, `${'ab\u0430'.repeat(20000)}\n\n${'c'.repeat(PAGE_CHARACTERS)}\n`,
    `[${'1,'.repeat(100000)}1]`,
  ];
  for (const [i, text] of texts.entries()) for (const language of ['plain', 'json'] satisfies Language[]) {
    const lines = linesOf(text);
    const pages = cutPages(lines);
    let shown = '';
    const count = { direction: 0, hidden: 0, letter: 0 };
    let next = 0;
    for (const page of pages) {
      expect(page.from === next || (page.part && page.part.n > 1 && page.from === next - 1), `${i}`).toBe(true);
      next = page.to;
      // Drawing the pages of a very long line looks at all of it each time: only some, but the marks of all.
      const rows = drawPage(lines, page, language);
      expect(rows.length).toBeLessThanOrEqual(PAGE_LINES);
      expect(rows.flat().reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(PAGE_CHARACTERS + 1);
      for (const p of rows.flat()) {
        if (p.mark) {
          count[p.mark.kind] += p.mark.count;
          if (p.mark.text !== p.text) throw new Error(`mark of ${i}`);
        } else if (/[\p{Cc}\p{Cf}]/u.test(p.text.replace(/\t/g, ''))) throw new Error(`unmarked in ${i}`);
        if (/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(p.text)) throw new Error(`half a character in ${i}`);
      }
      shown += rows.map((r) => r.map((p) => p.text).join('')).join('\n') + (!page.part || page.part.n === page.part.of ? '\n' : '');
    }
    expect(next).toBe(lines.length);
    expect(shown === `${text.replace(/\n$/, '')}\n`, `${i} ${language}`).toBe(true);
    const all = { direction: 0, hidden: 0, letter: 0 };
    for (const line of lines) for (const m of findMarks(line)) all[m.kind] += m.count;
    expect(count, `${i} ${language}`).toEqual(all);
  }
});
test('a letter and its accents stay on one page', () => {
  const rows = (line: string) => cutPages([line]).map((page) => drawPage([line], page, 'plain')[0]!);
  const textOf = (row: { text: string }[]) => row.map((p) => p.text).join('');
  const lettersOf = (row: ReturnType<typeof rows>[number]) => row.flatMap((p) => (p.mark ? [`${p.mark.text} ${p.mark.count}`] : []));
  // The page would end between the letter and its accent, or between two accents, or inside an accent of two halves.
  for (const [before, letter] of [[19_998, '\u0430\u0301'], [19_997, '\u0430\u0301\u0308'], [19_998, '\u0430\u{1d165}'], [19_997, '\u0430\u{1d165}']] as const) {
    const line = `${'x'.repeat(before)}p${letter}yee${'z'.repeat(50)}`;
    const [first, second, ...more] = rows(line);
    expect(more).toEqual([]);
    expect(textOf(first!)).toBe(`${'x'.repeat(before)}p`);
    expect(textOf(second!)).toBe(`${letter}yee${'z'.repeat(50)}`);
    expect(lettersOf(first!)).toEqual([]);
    expect(lettersOf(second!)).toEqual([`${letter} 1`]);
  }
  // Not only a marked letter: no page begins with an accent, and none is too large.
  for (const line of ['e\u0301'.repeat(30_000), `x${'e\u0301\u0302'.repeat(20_000)}`, `x${'\u26a0\ufe0f'.repeat(20_000)}`]) {
    const all = rows(line);
    expect(all.map(textOf).join('') === line).toBe(true);
    for (const row of all) {
      expect(/^\p{M}/u.test(textOf(row))).toBe(false);
      expect(textOf(row).length).toBeLessThanOrEqual(PAGE_CHARACTERS);
    }
  }
});
test('a page of accents without their letter is not called a letter', () => {
  // More accents than a page can hold: this cannot be kept together.
  const line = `p\u0430${'\u0301'.repeat(45_000)}yee`;
  const all = cutPages([line]).map((page) => drawPage([line], page, 'plain')[0]!);
  expect(all.length).toBeGreaterThan(2);
  expect(all.map((row) => row.map((p) => p.text).join('')).join('') === line).toBe(true);
  const labelled = all.flat().filter((p) => p.mark);
  expect(labelled.map((p) => [p.mark!.kind, p.mark!.count, p.text.startsWith('\u0430')])).toEqual([['letter', 1, true]]);
  const row = splitMarks([{ text: 'p\u0430\u0301\u0430yee', paint: 'plain' }]);
  expect(cutPieces(row, 2, 3)).toEqual([{ text: '\u0301', paint: 'plain' }]);
  expect(cutPieces(row, 2, 7).map((p) => [p.text, p.mark?.count])).toEqual([['\u0301\u0430', 1], ['yee', undefined]]);
});
test('a page says where it is', () => {
  const lines = ['a', ...Array<string>(499).fill('b'), 'c', 'd'.repeat(PAGE_CHARACTERS + 5), 'e'];
  const pages = cutPages(lines);
  expect(pages.map((p) => placeOf(p, 1503))).toEqual(['Lines 1 to 500 of 1,503', 'Line 501 of 1,503', 'Line 502 of 1,503, part 1 of 2', 'Line 502 of 1,503, part 2 of 2', 'Line 503 of 1,503']);
  expect(pages.map((p) => onlyPart(p, 1503))).toEqual([
    'Only the first 500 of 1,503 lines are shown.', 'Only line 501 of 1,503 is shown.', 'Only part 1 of 2 of line 502 is shown. The file has 1,503 lines.',
    'Only part 2 of 2 of line 502 is shown. The file has 1,503 lines.', 'Only line 503 of 1,503 is shown.',
  ]);
});
test('a sentence says how many there are and where, and the direction comes first', () => {
  const say = (text: string) => { const m = marksIn(linesOf(text)); return m && marksText(m, 'It has', 'It also has'); };
  expect(say(LOOKS_DIFFERENT)).toBe('It has 1 hidden character that changes the reading direction, in line 2. It also has 2 other hidden characters and 1 letter from another alphabet, in lines 5, 8 and 390.');
  expect(say('a\u200b')).toBe('It has 1 hidden character.');
  expect(say('a\nb\u200b\n')).toBe('It has 1 hidden character, in line 2.');
  expect(say(`${'a\u200b\n'.repeat(5000)}\u202e\u202c`)).toBe('It has 2 hidden characters that change the reading direction, in line 5,001. It also has 5,000 other hidden characters, in lines 1, 2, 3 and 4,997 more.');
  expect(say('a\nb')).toBeNull();
});
