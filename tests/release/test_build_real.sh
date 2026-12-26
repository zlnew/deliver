#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture build-real plain
cd "$FIXTURE_WORK"
version=0.1.0-beta.1
tag="v$version"
toolchain=$(awk -F'"' '/^channel[[:space:]]*=/{print $2; exit}' rust-toolchain.toml)
host_target=$(rustc +"$toolchain" -vV | awk '/^host: /{host=$2} END{print host}')
out="$FIXTURE_BASE/build.out"

if ! bash release.sh build >"$out" 2>&1; then
  cat "$out" >&2
  fail "real host build failed"
fi
archive="dist-release/$version/novalit-$tag-$host_target"
[[ -x "$archive" ]] || fail "real build did not produce host archive $archive"
(cd "dist-release/$version" && sha256sum -c SHA256SUMS.txt >/dev/null) || fail "real SHA256SUMS.txt check failed"
assert_contains "$out" "reproducible $host_target"
assert_eq "novalit $version" "$("./$archive" --version)" "built binary reports the wrong version"

node - "$(pwd)" "$host_target" <<'NODE'
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const cwd = process.argv[2];
const host = process.argv[3];
const version = '0.1.0-beta.1';
const tag = 'v' + version;
const dir = `dist-release/${version}`;
const state = JSON.parse(readFileSync(`${dir}/.build.json`, 'utf8'));
if (state.reproducible !== true) throw Error('state does not record reproducibility');
if (!state.built?.includes(host)) throw Error(`state does not list host target ${host}`);
const files = Array.isArray(state.files) ? state.files : [];
const file = files.find(item => item.name === `novalit-${tag}-${host}`);
if (!file) throw Error('state does not list the host archive');
const bytes = readFileSync(`${dir}/${file.name}`);
const digest = createHash('sha256').update(bytes).digest('hex');
if (digest !== file.sha256 || bytes.length !== file.size) throw Error('archive does not match .build.json');
for (const item of files) {
  const other = readFileSync(`${dir}/${item.name}`);
  const otherDigest = createHash('sha256').update(other).digest('hex');
  if (otherDigest !== item.sha256 || other.length !== item.size) {
    throw Error(`${item.name} does not match .build.json`);
  }
}
const {targets} = await import(pathToFileURL(resolve(cwd, 'ci/package.mjs')).href);
const built = new Set(state.built);
const skipped = new Map((state.skipped ?? []).map(item => [item.target, item.reason]));
for (const target of targets) {
  if (!built.has(target) && !skipped.has(target)) throw Error(`official target ${target} is neither built nor skipped`);
}
for (const [target, reason] of skipped) {
  if (typeof reason !== 'string' || !reason.trim()) throw Error(`empty skip reason for ${target}`);
}
if (host.endsWith('-linux-gnu')) {
  if (!/^[0-9]+(\.[0-9]+)+$/.test(file.glibc ?? '')) throw Error('dynamic glibc build did not record glibc version');
} else if (file.glibc !== null) {
  throw Error(`non-glibc build recorded glibc ${file.glibc}`);
}
NODE

if grep -q '^release.sh: skipped ' "$out"; then
  first_skip=$(grep '^release.sh: skipped ' "$out" | head -n 1 | awk '{print $3}' | tr -d ':')
  assert_contains "$out" "skipped $first_skip:"
fi
assert_not_contains "$out" "contains a canary"
echo "PASS real host build is reproducible, runnable, labelled for glibc and adapts to installed targets"
