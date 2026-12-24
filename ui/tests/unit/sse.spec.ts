import { expect, test } from '@playwright/test';
import { SseParser } from '../../src/lib/sse.ts';
import type { Frame } from '../../src/lib/sse.ts';

function parse(...chunks: string[]): Frame[] {
  const frames: Frame[] = [];
  const parser = new SseParser((f) => frames.push(f));
  chunks.forEach((c) => parser.push(c));
  return frames;
}

test('a frame has an id, a type and data', () => {
  expect(parse('id: 01A\nevent: task.ready\ndata: {"a":1}\n\n')).toEqual([{ id: '01A', data: '{"a":1}' }]);
});
test('the start frame has an id and no data; an empty id means the beginning', () => {
  expect(parse('id: 01A\n\n')).toEqual([{ id: '01A', data: null }]);
  expect(parse('id:\n\n')).toEqual([{ id: '', data: null }]);
  expect(parse('id\n\n')).toEqual([{ id: '', data: null }]);
});
test('a comment is a keepalive', () => {
  expect(parse(': keepalive\n\n')).toEqual([{ id: null, data: null }]);
});
test('a frame that is cut off is never reported', () => {
  expect(parse('id: 01A\ndata: {"a":1}\n')).toEqual([]);
  expect(parse('id: 01A')).toEqual([]);
});
test('chunks may end anywhere, also between CR and LF', () => {
  const whole = 'id: 01A\r\ndata: x\r\n\r\nid: 01B\r\ndata: y\r\n\r\n';
  const expected = [{ id: '01A', data: 'x' }, { id: '01B', data: 'y' }];
  expect(parse(whole)).toEqual(expected);
  expect(parse(...whole)).toEqual(expected);
  for (let cut = 1; cut < whole.length; cut += 1) expect(parse(whole.slice(0, cut), whole.slice(cut)), `cut at ${cut}`).toEqual(expected);
});
test('several data lines are one text, only one space after the colon is dropped', () => {
  expect(parse('data: a\ndata:  b\ndata:c\n\n')).toEqual([{ id: null, data: 'a\n b\nc' }]);
});
test('unknown fields are ignored', () => {
  expect(parse('retry: 10\nfoo: bar\nid: 1\ndata: x\n\n')).toEqual([{ id: '1', data: 'x' }]);
});
