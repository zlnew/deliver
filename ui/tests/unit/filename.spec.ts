import { expect, test } from '@playwright/test';
import { displayName } from '../../src/lib/filename.ts';
import { fileName } from '../../src/lib/copy.ts';

/** The shared table of client and server: REST contract §6.3, "Display name of a file". */
const NAMES: [string, string][] = [
  ['billing://artifacts/invoice-export.txt', 'invoice-export.txt'],
  ['https://host/a/report.pdf?token=abc#p2', 'report.pdf'],
  ['https://user:pass@host', 'Unnamed file'],
  ['https://host/out/', 'out'],
  ['urn:build:alpha', 'alpha'],
  ['out/my%20file.md', 'my file.md'],
  ['out/100%.txt', '100%.txt'],
  ['out/a%2Fb.txt', 'a\uFFFDb.txt'],
  ['out/%252e.txt', '%2e.txt'],
  ['out/evil%E2%80%AEtxt.exe', 'evil\uFFFDtxt.exe'],
  ['C:\\out\\x.csv', 'x.csv'],
  ['out/%2E%2E', 'Unnamed file'],
  ['data:text/plain,hello', 'Unnamed file'],
];
for (const [uri, name] of NAMES) test(`display name of ${uri}`, () => expect(displayName(uri)).toBe(name));

test('display name: rules that the table does not reach', () => {
  // Invalid UTF-8 stays as it is. Nothing is decoded twice.
  expect(displayName('out/%FF.txt')).toBe('%FF.txt');
  // Every invisible or direction character becomes visible.
  for (const c of ['\0', '\x1f', '\x7f', '\x9f', '\u2028', '\u2029', '\u061C', '\u200B', '\u200E', '\u200F', '\u202A', '\u2060', '\u2066', '\u2069', '\uFEFF', '\\']) {
    expect(displayName(`out/a${encodeURIComponent(c)}b`), `U+${c.charCodeAt(0).toString(16)}`).toBe('a\uFFFDb');
  }
  expect(displayName('out/%20%20')).toBe('Unnamed file');
  expect(displayName('?only=query')).toBe('Unnamed file');
  expect(displayName('DATA:text/plain,x')).toBe('Unnamed file');
  // With a slash in the rest, a colon is part of the name.
  expect(displayName('https://host/a:b')).toBe('a:b');
});

test('display name: a long one keeps its start and its ending, counted in characters', () => {
  expect(displayName(`out/${'a'.repeat(120)}`)).toBe('a'.repeat(120));
  const long = `${'😀'.repeat(100)}${'b'.repeat(40)}.txt`;
  const shown = displayName(`out/${long}`);
  expect([...shown]).toHaveLength(120);
  expect(shown).toBe(`${'😀'.repeat(80)}…${'b'.repeat(35)}.txt`);
});

test('no file at all is not an unnamed file', () => {
  expect(fileName(null)).toBe('No file yet');
  expect(fileName('https://user:pass@host')).toBe('Unnamed file');
});
