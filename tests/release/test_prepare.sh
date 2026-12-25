#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture prepare fast
install_check_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"

initial_main=$(git rev-parse main)
log="$FIXTURE_BASE/prepare.log"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0 >"$log" 2>&1; then
  cat "$log" >&2
  fail "prepare accepted a stable version"
fi
assert_eq "main" "$(git branch --show-current)" "stable version refusal left a new branch"
assert_contains "$log" "beta or rc"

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
const changelog = readFileSync('CHANGELOG.md', 'utf8');
if (!new RegExp('^## \\[' + want + '\\] - \\d{4}-\\d{2}-\\d{2}$', 'm').test(changelog)) {
  throw Error('changelog has no dated section for the new version');
}
const unreleased = changelog.match(/^## \[Unreleased\]\s*\n([\s\S]*?)^## \[/m)?.[1] ?? '';
if (unreleased.trim() !== '') throw Error('Unreleased text was not moved');
const section = changelog.split(/^## \[/m).find(part => part.startsWith(want + ']')) ?? '';
if (!section.includes('New web UI')) throw Error('old Unreleased text is not under the new version');
NODE

git log -1 --format=%s | grep -q '^chore(release):' || fail "prepare commit message is not chore(release)"
assert_eq "$initial_main" "$(git rev-parse main)" "prepare commit landed on main"
assert_eq "$branch" "$(git rev-parse --abbrev-ref HEAD)" "unexpected current branch"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh prepare 0.1.0-beta.3 >"$FIXTURE_BASE/prepare-again.log" 2>&1; then
  fail "prepare ran again on the release branch"
fi
assert_contains "$FIXTURE_BASE/prepare-again.log" "main"

echo "PASS prepare branch and version bump"
