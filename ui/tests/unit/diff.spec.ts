import { expect, test } from '@playwright/test';
import { compare, diff, pairLines, sectionsOf } from '../../src/lib/diff.ts';

const show = (before: string, now: string): string => diff(before, now).map((p) => (p.kind === 'same' ? p.text : p.kind === 'new' ? `[+${p.text}]` : `[-${p.text}]`)).join('');

test('the difference is found word by word, and a number is one word', () => {
  expect(show('It stops at 50,000 rows.', 'It stops at 20,000 rows.')).toBe('It stops at [-50,000][+20,000] rows.');
  // Words that changed side by side are one change.
  expect(show('and you like it.', 'and it feels calm.')).toBe('and [-you like it][+it feels calm].');
  expect(show('Same', 'Same')).toBe('Same');
  expect(show('', 'New')).toBe('[+New]');
});
test('both texts can be made again from the parts, whatever is in them', () => {
  for (const [a, b] of [['a\n\nb  c', 'a\nb c\n'], ['😀 é ‮x', '😀 e x'], ['x'.repeat(3), 'y '.repeat(2000)], ['one two '.repeat(700), 'two three '.repeat(700)]] as const) {
    const parts = diff(a, b);
    expect(parts.filter((p) => p.kind !== 'new').map((p) => p.text).join('')).toBe(a);
    expect(parts.filter((p) => p.kind !== 'gone').map((p) => p.text).join('')).toBe(b);
  }
});
test('each line finds its own old line, and a line that is new finds none', () => {
  expect(pairLines(['The file has the date and the shop.', 'Something else entirely.', 'Same.'], ['Same.', 'The file has the date.'])).toEqual(['The file has the date.', null, 'Same.']);
});
test('a plan is cut at its headings; what is gone from it is still there, marked', () => {
  expect(sectionsOf('Intro\n## Why\n- one\n* two\nthree').map((s) => [s.head, s.lines.map((l) => `${l.dot ? '•' : ''}${l.text}`)])).toEqual([['', ['Intro']], ['Why', ['•one', '•two', 'three']]]);
  const [why, gone] = compare('## Why\n- stays\n- brand new line', '## Why\n- stays\n- thrown out\n## Old\n- text');
  expect(why!.lines.map((l) => l.parts.map((p) => `${p.kind}:${p.text}`))).toEqual([['same:stays'], ['new:brand new line'], ['gone:thrown out']]);
  expect([gone!.head, gone!.lines[0]!.parts]).toEqual([[{ text: 'Old', kind: 'gone' }], [{ text: 'text', kind: 'gone' }]]);
});
