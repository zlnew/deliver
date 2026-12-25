#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture build-real plain
cd "$FIXTURE_WORK"
version=0.1.0-beta.1
tag="v$version"
archive="dist-release/$version/deliver-$tag-x86_64-unknown-linux-gnu"
out="$FIXTURE_BASE/build.out"

if ! bash release.sh build >"$out" 2>&1; then
  cat "$out" >&2
  fail "real host build failed"
fi
[[ -x "$archive" ]] || fail "real build did not produce $archive"
(cd "dist-release/$version" && sha256sum -c SHA256SUMS.txt >/dev/null) || fail "real SHA256SUMS.txt check failed"
assert_contains "$out" "reproducible x86_64-unknown-linux-gnu"
for target in x86_64-unknown-linux-musl aarch64-unknown-linux-musl aarch64-apple-darwin x86_64-apple-darwin x86_64-pc-windows-msvc; do
  assert_contains "$out" "skipped $target:"
done
assert_eq "deliver $version" "$("./$archive" --version)" "built binary reports the wrong version"

node - "$(pwd)" <<'NODE'
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const version = '0.1.0-beta.1';
const tag = 'v' + version;
const dir = `dist-release/${version}`;
const state = JSON.parse(readFileSync(`${dir}/.build.json`, 'utf8'));
if (state.reproducible !== true) throw Error('state does not record reproducibility');
if (!state.built?.includes('x86_64-unknown-linux-gnu')) throw Error('state does not list the host target');
const file = state.files?.find(item => item.name === `deliver-${tag}-x86_64-unknown-linux-gnu`);
if (!file) throw Error('state does not list the host archive');
const digest = createHash('sha256').update(readFileSync(`${dir}/${file.name}`)).digest('hex');
if (digest !== file.sha256) throw Error('archive hash does not match .build.json');
NODE

echo "PASS real host build is reproducible and runnable"
