#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture build-fake plain
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
build_log="$FIXTURE_BASE/build.log"
out="$FIXTURE_BASE/build.out"

if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_BUILD_LOG="$build_log" bash release.sh build >"$out" 2>&1; then
  cat "$out" >&2
  fail "build with fake toolchain failed"
fi

archive="dist-release/0.1.0-beta.1/deliver-v0.1.0-beta.1-x86_64-unknown-linux-gnu"
[[ -x "$archive" ]] || fail "missing host archive $archive"
(cd dist-release/0.1.0-beta.1 && sha256sum -c SHA256SUMS.txt >/dev/null) || fail "SHA256SUMS.txt check failed"
assert_eq "2" "$(grep -c '^ARGS .* build ' "$build_log")" "build did not run twice"
grep -qF -- "--remap-path-prefix=$FIXTURE_WORK=/src/deliver" "$build_log" || fail "missing workspace path remap"
grep -qF -- "--remap-path-prefix=$HOME=/src/cargo" "$build_log" || fail "missing home path remap"
grep -q '^CANARY=DELIVER_RELEASE_CANARY$' "$build_log" || fail "missing release canary env"
assert_eq "2" "$(grep '^TARGET_DIR=' "$build_log" | sort -u | wc -l | tr -d ' ')" "the two builds shared a target dir"
assert_contains "$out" "reproducible x86_64-unknown-linux-gnu"

for target in x86_64-unknown-linux-musl aarch64-unknown-linux-musl aarch64-apple-darwin x86_64-apple-darwin x86_64-pc-windows-msvc; do
  assert_contains "$out" "skipped $target:"
done
assert_contains "$out" "musl-gcc"
assert_contains "$out" "not installed"
assert_contains "$out" "macOS"
assert_contains "$out" "Windows"

node - "$(pwd)" <<'NODE'
import {readFileSync} from 'node:fs';
const version = '0.1.0-beta.1';
const state = JSON.parse(readFileSync(`dist-release/${version}/.build.json`, 'utf8'));
if (state.reproducible !== true) throw Error('state does not record reproducibility');
if (!state.built?.includes('x86_64-unknown-linux-gnu')) throw Error('state does not list the host target');
const skipped = Object.fromEntries((state.skipped ?? []).map(item => [item.target, item.reason]));
const official = [
  'x86_64-unknown-linux-musl', 'aarch64-unknown-linux-musl',
  'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc',
];
for (const target of official) {
  if (!skipped[target]) throw Error(`state does not record skipped ${target}`);
}
if (!/musl-gcc/.test(skipped['x86_64-unknown-linux-musl'])) throw Error('musl skip reason missing musl-gcc');
if (!/macOS/.test(skipped['x86_64-apple-darwin'])) throw Error('macOS skip reason unclear');
if (!/Windows/.test(skipped['x86_64-pc-windows-msvc'])) throw Error('Windows skip reason unclear');
const file = state.files?.find(item => item.name === 'deliver-v0.1.0-beta.1-x86_64-unknown-linux-gnu');
if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) throw Error('state does not record the archive hash');
NODE

printf '\nlocal edit\n' >> README.md
if PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/dirty.out" 2>&1; then
  fail "build ran on a dirty tree"
fi
assert_contains "$FIXTURE_BASE/dirty.out" "clean"

echo "PASS build flags, skipped targets, state and dirty-tree refusal"
