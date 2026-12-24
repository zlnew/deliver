import { expect, test } from '@playwright/test';
import { oldTests, problems, readRepo } from '../../scripts/test-mapping.mjs';
import type { Repo } from '../../scripts/test-mapping.mjs';

/** Every test of the old UI has a place in docs/ui-test-mapping.md. */
const good: Repo = {
  old: { 'ui/e2e/a.spec.ts': ['one', 'two | three'], 'ui/tests/list.md': ['(the whole file)'] },
  now: { 'smoke.spec.ts': ['a test'] }, pictures: ['pulse-390'], rust: { 'crates/x/tests/y.rs': ['fn_name'] },
  text: [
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
  expect(having('Retired', 'Later')).toEqual(['ui/e2e/a.spec.ts: "two | three": "Later" is no place']);
  expect(having('a.spec.ts (2)', 'a.spec.ts (3)')).toEqual(['ui/e2e/a.spec.ts: the heading says 3, there are 2']);
  expect(having('## ui/tests/list.md (1)', '')).toContain('ui/tests/list.md: no row for "(the whole file)"');
});
test('old tests are read from the files, however they are written', () => {
  expect(oldTests('a.ts', 'test("one \\"x\\"", async () => {\n  test.setTimeout(5);\n});\n  test(\'two\', () => {});\ntest(`three`, f);\n')).toEqual(['one "x"', 'two', 'three']);
  expect(() => oldTests('a.ts', 'test(name, f);')).toThrow('a.ts: a test whose title is not a plain text');
  expect(oldTests('helper.mjs', 'export const a = 1;')).toEqual(['(the whole file)']);
});
