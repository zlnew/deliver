#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

node - "$REPO_ROOT" <<'NODE'
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
const root = process.argv[2];
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const start = readme.indexOf('## Release');
const end = readme.indexOf('## Known limits', start);
if (start < 0 || end < 0) throw Error('README has no Release section');
const section = readme.slice(start, end);
for (const phrase of [
  'bash release.sh prepare 0.1.0-beta.2 --settings ../settings.json',
  'merge',
  'git pull',
  'bash release.sh build',
  'bash release.sh tag 0.1.0-beta.2 --confirm',
  'bash release.sh publish 0.1.0-beta.2 --confirm',
  '--settings',
  'npm --prefix ui ci',
  'Playwright',
  'ci/public-audit.md',
  "owner's explicit decision",
  'only on their word',
  '## [<version>]',
  'local build for Linux x86_64 with glibc',
  '.build.json',
  'install.sh --from-source',
  'five official targets',
  'env -u GH bash tests/release/run.sh',
]) {
  if (!section.includes(phrase)) throw Error(`README Release section is missing: ${phrase}`);
}
const order = [
  'bash release.sh prepare 0.1.0-beta.2 --settings ../settings.json',
  'merge',
  'git pull',
  'bash release.sh build',
  'bash release.sh tag 0.1.0-beta.2 --confirm',
  'bash release.sh publish 0.1.0-beta.2 --confirm',
].map(text => section.indexOf(text));
for (let i = 1; i < order.length; i += 1) {
  if (order[i] <= order[i - 1]) throw Error('README release steps are out of order');
}
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
const unreleased = changelog.split('## [Unreleased]')[1]?.split('\n## [')[0] ?? '';
if (!unreleased.includes('release.sh')) throw Error('CHANGELOG Unreleased does not mention release.sh');
NODE
echo "PASS README release steps are ordered and documented with local glibc labelling"
