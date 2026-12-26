import { expect, test } from '@playwright/test';
import { readBuild } from '../build.mjs';

/** NovaLit knows only its own sky. What ships names nobody who works or listens outside. */
test('AC-128 no text of the page names an agent, a kit or another tool', () => {
  const build = readBuild('dist');
  const texts = build.names.filter((n) => /\.(js|html|webmanifest)$/.test(n)).map((n) => build.text(n));
  expect(texts.join('')).toContain('It does not know who hears it.');
  expect(texts.flatMap((t) => t.match(/.{0,40}\b(agents?|kits?|claude|codex|github|webhooks?|outbox)\b.{0,40}/gi) ?? [])).toEqual([]);
});
