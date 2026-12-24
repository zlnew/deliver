import { expect, test } from '@playwright/test';
import { newTests, oldTests, problems, readRepo, rustTests } from '../../scripts/test-mapping.mjs';
import type { Repo } from '../../scripts/test-mapping.mjs';
import { copyRepo } from './repo-copy.mjs';

/** Every test of the old UI has a place in docs/ui-test-mapping.md. */
const good: Repo = {
  old: { 'ui/e2e/a.spec.ts': ['one', 'two | three'], 'ui/tests/list.md': ['(the whole file)'] },
  now: { 'smoke.spec.ts': ['a test'] }, pictures: ['pulse-390'], rust: { 'crates/x/tests/y.rs': ['fn_name'] }, cards: ['deliver-x'],
  text: [
    '| Old file | A new test | Another card | Retired |', '|---|---:|---:|---:|', '| `ui/e2e/a.spec.ts` | 1 | 0 | 1 |', '| `ui/tests/list.md` | 0 | 1 | 0 |', '| All | 1 | 1 | 1 |',
    '## ui/e2e/a.spec.ts (2)', '| Old test | Now | Note |', '|---|---|---|', '| one | `smoke.spec.ts`: a test<br>`visual/visual.spec.ts`: pulse-390<br>`crates/x/tests/y.rs`: fn_name | |',
    '| two \\| three | Retired | There is nothing like it any more. |', '## ui/tests/list.md (1)', '| (the whole file) | Card `deliver-x` | A person has to do it by hand. |',
  ].join('\n'),
};
const having = (from: string, to: string): string[] => problems({ ...good, text: good.text.replace(from, to) });

test('the list of old tests is complete, and every row leads somewhere', () => {
  expect(problems(readRepo())).toEqual([]);
});
test('the check finds each kind of mistake', () => {
  expect(problems(good)).toEqual([]);
  expect(having('| one |', '| won |')).toEqual(['ui/e2e/a.spec.ts: no row for "one"', 'ui/e2e/a.spec.ts: "won" is not an old test']);
  expect(having('| one | ', '| one | | |\n| one | ')).toEqual(['ui/e2e/a.spec.ts: "one" has 2 rows', 'ui/e2e/a.spec.ts: "one" has no place']);
  expect(having('`: a test', '`: another')).toEqual(['ui/e2e/a.spec.ts: "one": smoke.spec.ts has no test "another"']);
  expect(having('`smoke.', '`smock.')).toEqual(['ui/e2e/a.spec.ts: "one": there is no smock.spec.ts']);
  expect(having('pulse-390', 'pulse-391')).toEqual(['ui/e2e/a.spec.ts: "one": there is no picture pulse-391']);
  expect(having('fn_name', 'fn_other')).toEqual(['ui/e2e/a.spec.ts: "one": crates/x/tests/y.rs has no test "fn_other"']);
  expect(having('There is nothing like it any more.', '')).toEqual(['ui/e2e/a.spec.ts: "two | three" has no reason']);
  expect(having('A person has to do it by hand.', '-')).toEqual(['ui/tests/list.md: "(the whole file)" has no reason']);
  expect(having('| Retired | There', '| Later | There')).toEqual([
    'ui/e2e/a.spec.ts: "two | three": "Later" is no place', 'The table says 1, 0, 1 for ui/e2e/a.spec.ts, the rows say 1, 0, 0', 'The table says 1, 1, 1 for All, the rows say 1, 1, 0',
  ]);
  expect(having('a.spec.ts (2)', 'a.spec.ts (3)')).toEqual(['ui/e2e/a.spec.ts: the heading says 3, there are 2']);
  expect(having('There is nothing like it any more.', 'Nothing like it any more')).toEqual(['ui/e2e/a.spec.ts: "two | three" has no reason']);
  expect(having('There is nothing like it any more.', 'gone gone gone gone gone gone gone gone')).toEqual(['ui/e2e/a.spec.ts: "two | three" has no reason']);
  expect(having('`deliver-x`', '`deliver-y`')).toEqual(['ui/tests/list.md: "(the whole file)": there is no card deliver-y']);
  expect(having('| 1 | 0 | 1 |', '| 2 | 0 | 0 |')).toEqual(['The table says 2, 0, 0 for ui/e2e/a.spec.ts, the rows say 1, 0, 1']);
  expect(having('| All | 1 |', '| All | 2 |')).toEqual(['The table says 2, 1, 1 for All, the rows say 1, 1, 1']);
  expect(having("| `ui/tests/list.md` | 0 | 1 | 0 |\n", '')).toEqual(['The table has no line for ui/tests/list.md']);
  expect(having('| All |', '| `ui/tests/b.ts` | 0 | 0 | 0 |\n| All |')).toEqual(['The table has a line for ui/tests/b.ts, which has no rows']);
  expect(having('## ui/tests/list.md (1)', '')).toContain('ui/tests/list.md: no row for "(the whole file)"');
});
test('old tests are read from the files, however they are written', () => {
  expect(oldTests('a.ts', 'test("one \\"x\\"", async () => {\n  test.setTimeout(5);\n});\n  test(\'two\', () => {});\ntest(`three`, f);\n')).toEqual(['one "x"', 'two', 'three']);
  expect(() => oldTests('a.ts', 'test(name, f);')).toThrow('a.ts: a test whose title is not a plain text');
  expect(oldTests('helper.mjs', 'export const a = 1;')).toEqual(['(the whole file)']);
});
test('only a test that runs counts, not its name in a comment or in a text', () => {
  const source = [
    'test("real", async () => {});', 'test.fail(`known ${gap}`, f);', 'for (const x of y) { test("in a loop", f); }',
    '// test("in a comment", f);', '/* test("in a block", f);\n test("on a line of it", f); */', 'const text = \'test("in a text", f)\';', 'const more = `\ntest("in a long text", f);\n`;',
    'const address = "http://127.0.0.1/"; const quote = /["\']/;', 'test("after a pattern", f);', 'test.skip("skipped", f);', 'other.test("of something else", f);',
  ].join('\n');
  expect(newTests(source)).toEqual(['real', 'known ${gap}', 'in a loop', 'after a pattern']);
  expect(oldTests('a.ts', '/*\ntest("gone", f);\n*/\ntest("here", f);')).toEqual(['here']);
  expect(rustTests([
    '#[test]', 'fn plain() {}', '#[tokio::test(flavor = "current_thread")]', '#[allow(dead_code)]', 'async fn with_more() {}', 'fn helper() {}', '// #[test]', 'fn in_a_comment() {}',
    '/* #[test]', 'fn in_a_block() {} */', '#[test]', '#[ignore]', 'fn ignored() {}', '#[cfg(test)]', 'mod tests { fn inner() {} }',
  ].join('\n'))).toEqual(['plain', 'with_more']);
});
test('a wrong row in the real list is found', ({}, info) => {
  const copy = info.outputPath('repo');
  const spoil = copyRepo(copy);
  const doc = 'docs/ui-test-mapping.md';
  const found = (path: string, from: string, into: string): string[] => {
    const undo = spoil(path, from, into);
    try { return problems(readRepo(copy)); } finally { undo(); }
  };
  expect(problems(readRepo(copy))).toEqual([]);
  // A test that is only a comment now.
  expect(found('ui-next/tests/access.spec.ts', "test('every state is a word, never only a colour'", "// test('every state is a word, never only a colour'\nvoid ((..._: unknown[]) => {})(''"))
    .toEqual([expect.stringContaining('access.spec.ts has no test "every state is a word, never only a colour"')]);
  // A test in a group that is skipped, at any depth. In a group that runs it still counts.
  const state = "test('every state is a word, never only a colour', ";
  const group = (open: string): string[] => found('ui-next/tests/access.spec.ts', state, `${open} () => { test('every state is a word, never only a colour', () => {}); });\ntest('another', `);
  for (const open of ["test.describe.skip('all',", "describe.skip('all',", "test.describe.fixme('all',", "test.skip('outer',", "describe.fixme('all',", "test.fixme('outer',"]) {
    expect(group(open), open).toEqual([expect.stringContaining('access.spec.ts has no test "every state is a word, never only a colour"')]);
  }
  expect(group("test.describe('all',")).toEqual([]);
  expect(newTests("test.describe.skip('a', () => { test.describe('b', () => { test('deep', f); }); });\ntest.describe('x', () => { test('real', f); });")).toEqual(['real']);
  expect(oldTests('a.ts', "test.describe.skip('a', () => { test('old', f); });")).toEqual(['old']);
  // A function in a Rust file that is not a test.
  const rust = 'crates/deliver-server/tests/isolation.rs';
  const undo = spoil(rust, 'fn ac_dlv_027_inert_data', 'fn ac_dlv_027_inert_data() {}\nfn a_helper() {}\nfn the_rest');
  expect(found(doc, `\`${rust}\`: ac_dlv_027_inert_data`, `\`${rust}\`: a_helper`)).toContainEqual(expect.stringContaining(`${rust} has no test "a_helper"`));
  undo();
  expect(found(doc, 'On a wide screen the detail is always open beside the list, so there is no Back button that hides it.', 'x'.repeat(40))).toEqual([expect.stringContaining('has no reason')]);
  expect(found(doc, 'Card `deliver-ui-ui-human-verification`', 'Card `deliver-ui-nobody`')).toEqual(['ui/tests/walkthrough.md: "(the whole file)": there is no card deliver-ui-nobody']);
  expect(found(doc, '| `ui/e2e/offline.spec.ts` | 13 | 0 | 0 |', '| `ui/e2e/offline.spec.ts` | 0 | 13 | 0 |')).toEqual(['The table says 0, 13, 0 for ui/e2e/offline.spec.ts, the rows say 13, 0, 0']);
});
