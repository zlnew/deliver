#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture prepare-empty-unreleased fast
install_check_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
node - <<'NODE'
import {readFileSync, writeFileSync} from 'node:fs';
const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');
const start = lines.findIndex(line => /^## \[Unreleased\]\s*$/.test(line));
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^## \[/.test(lines[i])) { end = i; break; }
}
const output = [...lines.slice(0, start + 1), '', ...lines.slice(end)];
writeFileSync('CHANGELOG.md', output.join('\n'));
NODE
commit_push "$FIXTURE_WORK" "empty unreleased section"
before_head=$(git rev-parse HEAD)
before_cargo=$(git rev-parse 'HEAD:Cargo.toml')
if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-beta.2 >"$FIXTURE_BASE/prepare-empty.log" 2>&1; then
  fail "prepare accepted an empty Unreleased section"
fi
assert_contains "$FIXTURE_BASE/prepare-empty.log" "Unreleased"
assert_eq "$before_head" "$(git rev-parse HEAD)" "failed prepare moved HEAD"
assert_eq "$before_cargo" "$(git rev-parse 'HEAD:Cargo.toml')" "failed prepare changed Cargo.toml"
assert_eq "main" "$(git branch --show-current)" "failed prepare left a new branch"
if git show-ref --verify --quiet refs/heads/release/v0.1.0-beta.2; then
  fail "failed prepare created the release branch"
fi
assert_eq "" "$(git status --porcelain)" "failed prepare left the tree dirty"
echo "PASS prepare validates empty Unreleased before branching or writing"

make_fixture prepare fast
install_check_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"

initial_main=$(git rev-parse main)
log="$FIXTURE_BASE/prepare.log"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0 >"$log" 2>&1; then
  cat "$log" >&2
  fail "prepare accepted a stable version without a matching beta or rc on origin"
fi
assert_eq "main" "$(git branch --show-current)" "stable version refusal left a new branch"
assert_contains "$log" "beta or rc"
assert_contains "$log" "on origin"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.0.1-beta.1 >"$FIXTURE_BASE/prepare-lower.log" 2>&1; then
  cat "$FIXTURE_BASE/prepare-lower.log" >&2
  fail "prepare accepted a version lower than current"
fi
assert_contains "$FIXTURE_BASE/prepare-lower.log" "newer"
assert_eq "main" "$(git branch --show-current)" "lower version refusal left a new branch"
if git show-ref --verify --quiet refs/heads/release/v0.0.1-beta.1; then
  fail "lower version refusal created a release branch"
fi

git tag -a v0.1.0-beta.2 -m "existing tag"
if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-beta.2 >"$FIXTURE_BASE/prepare-existing-tag.log" 2>&1; then
  cat "$FIXTURE_BASE/prepare-existing-tag.log" >&2
  fail "prepare accepted an existing tag version"
fi
assert_contains "$FIXTURE_BASE/prepare-existing-tag.log" "already exists"
git tag -d v0.1.0-beta.2 >/dev/null
assert_eq "main" "$(git branch --show-current)" "existing tag refusal left a new branch"

if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-beta.2 >"$log" 2>&1; then
  cat "$log" >&2
  fail "prepare 0.1.0-beta.2 failed"
fi

branch=$(git branch --show-current)
[[ "$branch" != "main" ]] || fail "prepare stayed on main"
assert_eq "" "$(git status --porcelain)" "prepare left the tree dirty"
assert_eq "$initial_main" "$(git rev-parse main)" "prepare moved local main"
assert_eq "$initial_main" "$(git -C "$FIXTURE_ORIGIN" rev-parse refs/heads/main)" "prepare changed origin main"
if git -C "$FIXTURE_ORIGIN" show-ref --verify --quiet "refs/heads/$branch"; then
  fail "prepare pushed the release branch"
fi

grep -q '^version = "0\.1\.0-beta\.2"$' Cargo.toml || fail "Cargo.toml workspace version not bumped"
node - "$(pwd)" <<'NODE'
import {readFileSync} from 'node:fs';
const want = '0.1.0-beta.2';
const lock = readFileSync('Cargo.lock', 'utf8');
const blocks = lock.split(/^\[\[package\]\]\s*$/m).slice(1);
const locals = blocks.map(block => ({
  name: block.match(/^name = "([^"]+)"/m)?.[1],
  version: block.match(/^version = "([^"]+)"/m)?.[1],
})).filter(p => p.name && /^deliver-(cli|core|server|store)$/.test(p.name));
if (locals.length !== 4) throw Error('expected 4 local crates in Cargo.lock');
for (const local of locals) {
  if (local.version !== want) throw Error(`${local.name} stayed at ${local.version}`);
}
const ui = JSON.parse(readFileSync('ui/package.json', 'utf8'));
if (ui.version !== want) throw Error(`ui/package.json version is ${ui.version}`);
const uiLock = JSON.parse(readFileSync('ui/package-lock.json', 'utf8'));
if (uiLock.version !== want) throw Error(`ui/package-lock.json version is ${uiLock.version}`);
if (uiLock.packages[''].version !== want) throw Error(`ui/package-lock.json root package version is ${uiLock.packages[''].version}`);
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const heading = `## [${want}]`;
if (!changelog.split('\n').includes(heading)) {
  throw Error('changelog has no exact version heading');
}
if (changelog.split('\n').some(line => line.startsWith(heading + ' - '))) {
  throw Error('changelog version heading must not carry a date');
}
const unreleased = changelog.match(/^## \[Unreleased\]\s*\n([\s\S]*?)^## \[/m)?.[1] ?? '';
if (unreleased.trim() !== '') throw Error('Unreleased text was not moved');
const section = changelog.split(/^## \[/m).find(part => part.startsWith(want + ']')) ?? '';
if (!section.includes('New web UI')) throw Error('old Unreleased text is not under the new version');
NODE

git log -1 --format=%s | grep -q '^chore(release):' || fail "prepare commit message is not chore(release)"
git show --name-only --format= HEAD | grep -qx 'ui/package-lock.json' || fail "prepare did not commit ui/package-lock.json"
assert_eq "$initial_main" "$(git rev-parse main)" "prepare commit landed on main"
assert_eq "$branch" "$(git rev-parse --abbrev-ref HEAD)" "unexpected current branch"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-beta.3 >"$FIXTURE_BASE/prepare-again.log" 2>&1; then
  fail "prepare ran again on the release branch"
fi
assert_contains "$FIXTURE_BASE/prepare-again.log" "main"

echo "PASS prepare branch and version bump across Cargo.toml, Cargo.lock, ui/package.json, ui/package-lock.json and CHANGELOG.md"

make_fixture prepare-stable fast
install_check_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
git -C "$FIXTURE_ORIGIN" tag v0.1.0-beta.1 main
PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0
assert_eq "release/v0.1.0" "$(git branch --show-current)" "stable release branch"
git switch -q main
git merge -q --ff-only release/v0.1.0
git push -q origin main
if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-rc.2 >"$FIXTURE_BASE/downgrade.log" 2>&1; then
  fail "prepare accepted a prerelease after stable"
fi
assert_contains "$FIXTURE_BASE/downgrade.log" "newer"
echo "PASS stable follows a matching beta and outranks its rc"
