#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO_ROOT=$(cd "$here/../.." && pwd -P)

node - "$REPO_ROOT" <<'NODE'
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
const root = process.argv[2];
const page = readFileSync(join(root, 'docs/release.md'), 'utf8');
for (const phrase of [
  'bash release.sh prepare 0.1.0-beta.2',
  'merge',
  'git pull',
  'bash release.sh build',
  'bash release.sh tag 0.1.0-beta.2 --confirm',
  'bash release.sh publish 0.1.0-beta.2 --confirm',
  'npm --prefix ui ci',
  'Playwright',
  "owner's explicit decision",
  'only on their word',
  '## [<version>]',
  'local build for Linux x86_64 with glibc',
  '.build.json',
  'install.sh --from-source',
  'five official targets',
  'env -u GH bash tests/release/run.sh',
]) {
  if (!page.includes(phrase)) throw Error(`docs/release.md is missing: ${phrase}`);
}
const order = [
  'bash release.sh prepare 0.1.0-beta.2',
  'merge',
  'git pull',
  'bash release.sh build',
  'bash release.sh tag 0.1.0-beta.2 --confirm',
  'bash release.sh publish 0.1.0-beta.2 --confirm',
].map(text => page.indexOf(text));
for (let i = 1; i < order.length; i += 1) {
  if (order[i] <= order[i - 1]) throw Error('release steps are out of order');
}
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
if (!changelog.includes('release.sh')) throw Error('CHANGELOG does not mention release.sh');
NODE
echo "PASS release steps are ordered and documented with local glibc labelling"
