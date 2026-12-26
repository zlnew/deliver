#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture build-musl plain
install_build_stubs "$FIXTURE_BIN"
cat > "$FIXTURE_BIN/musl-gcc" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$FIXTURE_BIN/musl-gcc"
cd "$FIXTURE_WORK"
build_log="$FIXTURE_BASE/build.log"
out="$FIXTURE_BASE/build.out"

if ! PATH="$FIXTURE_BIN:$PATH" \
  FIXTURE_BUILD_LOG="$build_log" \
  FIXTURE_HOST_TARGET="x86_64-unknown-linux-musl" \
  FIXTURE_INSTALLED_TARGETS="x86_64-unknown-linux-musl" \
  bash release.sh build >"$out" 2>&1; then
  cat "$out" >&2
  fail "musl build with fake tools failed"
fi

version=0.1.0-beta.1
tag="v$version"
archive="dist-release/$version/novalit-$tag-x86_64-unknown-linux-musl"
[[ -x "$archive" ]] || fail "missing musl archive $archive"
(cd "dist-release/$version" && sha256sum -c SHA256SUMS.txt >/dev/null) || fail "musl SHA256SUMS.txt check failed"
assert_eq "2" "$(grep -c '^ARGS .* build .*--target x86_64-unknown-linux-musl' "$build_log")" "musl build did not run twice"
assert_eq "2" "$(grep -c '^CC=musl-gcc$' "$build_log")" "musl build did not receive CC=musl-gcc"
assert_eq "2" "$(grep -c -- '-C linker=musl-gcc' "$build_log")" "musl build did not link with musl-gcc"
assert_contains "$out" "reproducible x86_64-unknown-linux-musl"

node - "$(pwd)" <<'NODE'
import {readFileSync} from 'node:fs';
const version = '0.1.0-beta.1';
const state = JSON.parse(readFileSync(`dist-release/${version}/.build.json`, 'utf8'));
if (!state.built?.includes('x86_64-unknown-linux-musl')) throw Error('state does not list the built musl target');
if (state.glibc !== null) throw Error('static musl build should not record glibc');
const file = state.files?.find(item => item.name === `novalit-v${version}-x86_64-unknown-linux-musl`);
if (!file) throw Error('state does not list the musl archive');
if (file.glibc !== null) throw Error('musl archive should not record glibc');
if (!state.skipped?.some(item => item.target === 'x86_64-pc-windows-msvc')) {
  throw Error('windows target should be skipped');
}
NODE
echo "PASS musl build receives CC=musl-gcc and the native linker flag"
