import { expect, test } from '@playwright/test';
import { fileState } from '../../src/lib/domain.ts';
import type { SubmittedFile } from '../../src/lib/types.ts';

const copy = (content_hash: string | null) => ({ content_hash }) as SubmittedFile;
const same = { latched: false, replaced: false, refused: false, handedIn: 'a', opened: copy('a'), now: copy('a') };

test('of several things that happened to a file, the strictest one counts', () => {
  expect(fileState(same)).toBeNull();
  expect(fileState({ ...same, opened: null, now: null })).toBeNull();
  // Alone.
  expect(fileState({ ...same, latched: true })).toBe('changed');
  expect(fileState({ ...same, replaced: true })).toBe('changed');
  expect(fileState({ ...same, refused: true })).toBe('broken');
  expect(fileState({ ...same, now: copy('b') })).toBe('broken');
  expect(fileState({ ...same, opened: copy('b') })).toBe('changed');
  // Together. While the copy is known to be another one, or another file is there, nothing may be decided.
  for (const refused of [false, true]) for (const now of [copy('a'), copy('b')]) {
    expect(fileState({ ...same, refused, now, latched: true })).toBe('changed');
    expect(fileState({ ...same, refused, now, replaced: true })).toBe('changed');
  }
  expect(fileState({ ...same, refused: true, now: copy('b') })).toBe('broken');
});
