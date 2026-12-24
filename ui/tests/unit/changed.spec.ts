import { expect, test } from '@playwright/test';
import { changedCopies } from '../../src/lib/changed.ts';
import type { SubmittedFile } from '../../src/lib/types.ts';

const copy = (task_key: string, content_hash = 'a'): SubmittedFile => ({ task_key, artifact_hash: 'a', content_hash }) as SubmittedFile;
const reads = (file: SubmittedFile | null) => () => Promise.resolve({ file });

test('only a comparison that began after the change was seen ends it', async () => {
  const file = copy('TASK-1');
  let answer = (): void => undefined;
  const before = changedCopies.compare('p', () => new Promise<{ file: SubmittedFile }>((done) => { answer = () => done({ file }); }));
  changedCopies.add('p', file);
  expect(changedCopies.has('p', file)).toBe(true);
  answer();
  await before;
  expect(changedCopies.has('p', file)).toBe(true);
  await changedCopies.compare('p', reads(file));
  expect(changedCopies.has('p', file)).toBe(false);
});
test('a comparison that fails, finds no file, or is about another copy ends nothing', async () => {
  const file = copy('TASK-2');
  changedCopies.add('p', file);
  await expect(changedCopies.compare('p', () => Promise.reject(new Error('500')))).rejects.toThrow('500');
  await changedCopies.compare('p', reads(null));
  await changedCopies.compare('p', reads(copy('TASK-2', 'b')));
  await changedCopies.compare('q', reads(file));
  expect(changedCopies.has('p', file)).toBe(true);
  expect(changedCopies.has('q', file)).toBe(false);
  expect(changedCopies.has('p', copy('TASK-2', 'b'))).toBe(false);
  expect(changedCopies.has('p', null)).toBe(false);
});
