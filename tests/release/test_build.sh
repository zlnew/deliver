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

version=0.1.0-beta.1
tag="v$version"
archive="dist-release/$version/deliver-$tag-x86_64-unknown-linux-gnu"
[[ -x "$archive" ]] || fail "missing host archive $archive"
(cd "dist-release/$version" && sha256sum -c SHA256SUMS.txt >/dev/null) || fail "SHA256SUMS.txt check failed"
assert_eq "2" "$(grep -c '^ARGS .* build ' "$build_log")" "build did not run twice"
assert_contains "$build_log" "ARGS +1.100.1 build"
grep -qF -- "--remap-path-prefix=$FIXTURE_WORK=/src/deliver" "$build_log" || fail "missing workspace path remap"
grep -qF -- "--remap-path-prefix=$HOME=/src/cargo" "$build_log" || fail "missing home path remap"
grep -q '^CANARY=DELIVER_RELEASE_CANARY$' "$build_log" || fail "missing release canary env"
grep -q '^TMPDIR=.*/dist-release/' "$build_log" || fail "build TMPDIR is not inside dist-release"
assert_eq "2" "$(grep '^TARGET_DIR=' "$build_log" | sort -u | wc -l | tr -d ' ')" "the two builds shared a target dir"
assert_contains "$out" "reproducible x86_64-unknown-linux-gnu"

node - "$(pwd)" <<'NODE'
import {readFileSync} from 'node:fs';
const version = '0.1.0-beta.1';
const tag = 'v' + version;
const state = JSON.parse(readFileSync(`dist-release/${version}/.build.json`, 'utf8'));
if (state.reproducible !== true) throw Error('state does not record reproducibility');
if (!state.built?.includes('x86_64-unknown-linux-gnu')) throw Error('state does not list the host target');
if (state.glibc !== '2.38') throw Error(`state glibc is ${state.glibc}`);
const skipped = Object.fromEntries((state.skipped ?? []).map(item => [item.target, item.reason]));
const official = [
  'x86_64-unknown-linux-musl', 'aarch64-unknown-linux-musl',
  'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc',
];
for (const target of official) {
  if (!skipped[target]) throw Error(`state does not record skipped ${target}`);
  if (!skipped[target].trim()) throw Error(`empty skip reason for ${target}`);
}
const file = state.files?.find(item => item.name === `deliver-${tag}-x86_64-unknown-linux-gnu`);
if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) throw Error('state does not record the archive hash');
if (file.glibc !== '2.38') throw Error(`archive glibc is ${file.glibc}`);
NODE
assert_contains "$out" "skipped x86_64-unknown-linux-musl:"
assert_contains "$out" "not installed"

printf '\nlocal edit\n' >> README.md
if PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/dirty.out" 2>&1; then
  fail "build ran on a dirty tree"
fi
assert_contains "$FIXTURE_BASE/dirty.out" "clean"
echo "PASS build flags, glibc state, skipped targets, state and dirty-tree refusal"

make_fixture build-different plain
install_build_stubs "$FIXTURE_BIN"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" FIXTURE_DIFFER_RUN=1 bash release.sh build) >"$FIXTURE_BASE/different.out" 2>&1; then
  fail "build passed when the two builds differed"
fi
assert_contains "$FIXTURE_BASE/different.out" "reproducibility check failed"
if [[ -d "$FIXTURE_WORK/dist-release/0.1.0-beta.1" ]]; then
  fail "failed reproducibility check left release files"
fi
echo "PASS build refuses non-reproducible output"

make_fixture build-canary plain
install_build_stubs "$FIXTURE_BIN"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" FIXTURE_CANARY=1 bash release.sh build) >"$FIXTURE_BASE/canary.out" 2>&1; then
  fail "build accepted a binary containing the canary"
fi
assert_contains "$FIXTURE_BASE/canary.out" "canary"
if [[ -d "$FIXTURE_WORK/dist-release/0.1.0-beta.1" ]]; then
  fail "failed canary check left release files"
fi
echo "PASS build rejects the canary marker"

make_fixture "build with space" plain
install_build_stubs "$FIXTURE_BIN"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/space.out" 2>&1; then
  fail "build accepted a checkout path containing whitespace"
fi
assert_contains "$FIXTURE_BASE/space.out" "whitespace"
echo "PASS build refuses whitespace in remapped paths with a clear message"

make_fixture build-broken-index plain
install_build_stubs "$FIXTURE_BIN"
printf '\nuncommitted edit\n' >> "$FIXTURE_WORK/README.md"
printf 'broken index\n' > "$FIXTURE_WORK/.git/index"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/build-broken-index.out" 2>&1; then
  fail "build accepted a broken git index"
fi
assert_contains "$FIXTURE_BASE/build-broken-index.out" "git status failed"
echo "PASS build fails clearly when git status fails"

make_fixture build-hidden-untracked plain
install_build_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" config status.showUntrackedFiles no
mkdir -p "$FIXTURE_WORK/.cargo" "$FIXTURE_WORK/ui/dist"
printf 'fn main() {}\n' > "$FIXTURE_WORK/crates/deliver-cli/build.rs"
printf '[build]\nrustflags = []\n' > "$FIXTURE_WORK/.cargo/config.toml"
printf '<!doctype html>\n' > "$FIXTURE_WORK/ui/dist/evil.html"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/build-hidden-untracked.out" 2>&1; then
  fail "build accepted untracked files hidden by showUntrackedFiles=no"
fi
assert_contains "$FIXTURE_BASE/build-hidden-untracked.out" "not clean"
echo "PASS build sees untracked files when showUntrackedFiles=no is configured"

make_fixture build-no-glibc plain
install_build_stubs "$FIXTURE_BIN"
cat > "$FIXTURE_BIN/objdump" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "$FIXTURE_BIN/readelf" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$FIXTURE_BIN/objdump" "$FIXTURE_BIN/readelf"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/build-no-glibc.out" 2>&1; then
  fail "build accepted a glibc target without a detected minimum glibc version"
fi
assert_contains "$FIXTURE_BASE/build-no-glibc.out" "glibc"
if [[ -d "$FIXTURE_WORK/dist-release/0.1.0-beta.1" ]]; then
  fail "failed glibc detection left release files"
fi
echo "PASS build fails when a glibc target has no detected minimum glibc version"
