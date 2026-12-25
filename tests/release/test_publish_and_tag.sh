#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

configure_github_origin() {
  local work=$1 origin=$2
  git -C "$work" remote set-url origin "https://github.com/zlnew/deliver.git"
  git -C "$work" config url."$origin".insteadOf "https://github.com/zlnew/deliver.git"
}

make_fixture publish-off-main fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
version=0.1.0-beta.1
tag="v$version"
git checkout -q -b evil
printf '\nunreviewed work\n' >> README.md
git add README.md
git commit -qm "unreviewed commit"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/offmain-build.out" 2>&1; then
  cat "$FIXTURE_BASE/offmain-build.out" >&2
  fail "off-main fixture build failed"
fi
git tag -a "$tag" -m "unreviewed tag" HEAD
git push -q origin "refs/tags/$tag"
git checkout -q main
: > "$FIXTURE_BASE/offmain-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/offmain-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-offmain.out" 2>&1; then
  fail "publish accepted a tag whose commit is not on main"
fi
assert_contains "$FIXTURE_BASE/publish-offmain.out" "not on main"
[[ ! -s "$FIXTURE_BASE/offmain-gh.log" ]] || fail "gh was called for an off-main tag"
echo "PASS publish refuses a tag whose commit is not on main"

make_fixture publish-swap fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/swap-build.out" 2>&1; then
  cat "$FIXTURE_BASE/swap-build.out" >&2
  fail "swap fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/swap-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/swap-tag.out" >&2
  fail "swap fixture tag failed"
fi
archive="dist-release/$version/deliver-$tag-x86_64-unknown-linux-gnu"
: > "$FIXTURE_BASE/swap-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/swap-gh.log" FIXTURE_SWAP_TARGET="$PWD/$archive" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-swap.out" 2>&1; then
  fail "publish uploaded a binary swapped while check was running"
fi
assert_contains "$FIXTURE_BASE/publish-swap.out" "does not match .build.json"
[[ ! -s "$FIXTURE_BASE/swap-gh.log" ]] || fail "gh was called after the binary changed during check"
echo "PASS publish re-verifies the build files after check and before upload"

make_fixture publish-labels fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/labels-build.out" 2>&1; then
  cat "$FIXTURE_BASE/labels-build.out" >&2
  fail "labels fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/labels-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/labels-tag.out" >&2
  fail "labels fixture tag failed"
fi
state="dist-release/$version/.build.json"
cp "$state" "$FIXTURE_BASE/labels-state.bak"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.files[0].glibc = "2.17";
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "$state"
: > "$FIXTURE_BASE/labels-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/labels-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-glibc-label.out" 2>&1; then
  fail "publish accepted a changed file glibc label"
fi
assert_contains "$FIXTURE_BASE/publish-glibc-label.out" "glibc"
[[ ! -s "$FIXTURE_BASE/labels-gh.log" ]] || fail "gh was called with a changed file glibc label"
cp "$FIXTURE_BASE/labels-state.bak" "$state"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.glibc = "2.17";
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "$state"
: > "$FIXTURE_BASE/labels-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/labels-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-overall-glibc-label.out" 2>&1; then
  fail "publish accepted a changed overall glibc label"
fi
assert_contains "$FIXTURE_BASE/publish-overall-glibc-label.out" "glibc"
[[ ! -s "$FIXTURE_BASE/labels-gh.log" ]] || fail "gh was called with a changed overall glibc label"
cp "$FIXTURE_BASE/labels-state.bak" "$state"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.files[0].target = "x86_64-unknown-linux-musl";
state.built = ["x86_64-unknown-linux-musl"];
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "$state"
: > "$FIXTURE_BASE/labels-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/labels-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-target-label.out" 2>&1; then
  fail "publish accepted a changed target label in build state"
fi
assert_contains "$FIXTURE_BASE/publish-target-label.out" "target"
[[ ! -s "$FIXTURE_BASE/labels-gh.log" ]] || fail "gh was called with a changed target label"
cp "$FIXTURE_BASE/labels-state.bak" "$state"
echo "PASS publish validates glibc and target labels before writing notes"

make_fixture tag-pushurl fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/pushurl-build.out" 2>&1; then
  cat "$FIXTURE_BASE/pushurl-build.out" >&2
  fail "pushurl fixture build failed"
fi
git init -q --bare "$FIXTURE_BASE/other-origin.git"
git config remote.origin.pushurl "$FIXTURE_BASE/other-origin.git"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/tag-pushurl.out" 2>&1; then
  fail "tag pushed to a different remote.origin.pushurl"
fi
assert_contains "$FIXTURE_BASE/tag-pushurl.out" "push URL"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag reached origin despite a different pushurl"
fi
if git -C "$FIXTURE_BASE/other-origin.git" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag reached the pushurl repository"
fi
if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was created locally despite a different pushurl"
fi
echo "PASS tag refuses when remote.origin.pushurl differs from the fetch URL"

make_fixture publish-bad-origin fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
bad_url="git@git-alias.invalid:zlnew/deliver.git"
git remote set-url origin "$bad_url"
git config url."$FIXTURE_ORIGIN".insteadOf "$bad_url"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/badorigin-build.out" 2>&1; then
  cat "$FIXTURE_BASE/badorigin-build.out" >&2
  fail "bad origin fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/badorigin-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/badorigin-tag.out" >&2
  fail "bad origin fixture tag failed"
fi
: > "$FIXTURE_BASE/badorigin-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/badorigin-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-badorigin.out" 2>&1; then
  fail "publish accepted an unknown GitHub host"
fi
assert_contains "$FIXTURE_BASE/publish-badorigin.out" "github.com"
[[ ! -s "$FIXTURE_BASE/badorigin-gh.log" ]] || fail "gh was called for an unknown origin host"

ssh_user=git
ssh_bad="ssh://${ssh_user}@ssh.github.com:443/zlnew/deliver.git"
git remote set-url origin "$ssh_bad"
git config url."$FIXTURE_ORIGIN".insteadOf "$ssh_bad"
: > "$FIXTURE_BASE/badorigin-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/badorigin-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-badssh.out" 2>&1; then
  fail "publish accepted ssh.github.com:443 as a repository host"
fi
assert_contains "$FIXTURE_BASE/publish-badssh.out" "github.com"
[[ ! -s "$FIXTURE_BASE/badorigin-gh.log" ]] || fail "gh was called for ssh.github.com"

git remote set-url origin "$FIXTURE_ORIGIN"
git config --unset url."$FIXTURE_ORIGIN".insteadOf || true
: > "$FIXTURE_BASE/badorigin-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/badorigin-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-badlocal.out" 2>&1; then
  fail "publish accepted a local path as a repository"
fi
assert_contains "$FIXTURE_BASE/publish-badlocal.out" "github.com"
[[ ! -s "$FIXTURE_BASE/badorigin-gh.log" ]] || fail "gh was called for a local origin path"
echo "PASS publish requires github.com/<owner>/<repo> from origin"

make_fixture tag-lsremote-warn fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/warn-build.out" 2>&1; then
  cat "$FIXTURE_BASE/warn-build.out" >&2
  fail "ls-remote warning fixture build failed"
fi
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" FIXTURE_GIT_WARN=1 FIXTURE_GIT_DECOY_REF=1 bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/tag-lsremote-warn.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-lsremote-warn.out" >&2
  fail "tag failed when ls-remote wrote stderr or decoy refs"
fi
assert_eq "$(git rev-parse HEAD)" "$(git -C "$FIXTURE_ORIGIN" rev-parse "refs/tags/$tag^{commit}")" "tag did not land at HEAD with ls-remote noise"
echo "PASS ls-remote stderr and decoy refs do not break tag"

make_fixture publish-aarch64 fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_HOST_TARGET=aarch64-unknown-linux-gnu FIXTURE_INSTALLED_TARGETS=aarch64-unknown-linux-gnu bash release.sh build >"$FIXTURE_BASE/aarch64-build.out" 2>&1; then
  cat "$FIXTURE_BASE/aarch64-build.out" >&2
  fail "aarch64 glibc fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_HOST_TARGET=aarch64-unknown-linux-gnu bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/aarch64-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/aarch64-tag.out" >&2
  fail "aarch64 glibc fixture tag failed"
fi
: > "$FIXTURE_BASE/aarch64-gh.log"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/aarch64-gh.log" FIXTURE_HOST_TARGET=aarch64-unknown-linux-gnu bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/aarch64-publish.out" 2>&1; then
  cat "$FIXTURE_BASE/aarch64-publish.out" >&2
  fail "aarch64 glibc fixture publish failed"
fi
assert_contains "$FIXTURE_BASE/aarch64-gh.log" "Linux aarch64 with glibc"
assert_contains "$FIXTURE_BASE/aarch64-gh.log" "GLIBC_2.38"
assert_not_contains "$FIXTURE_BASE/aarch64-gh.log" "Linux x86_64"
echo "PASS notes derive the Linux architecture from the real target"

make_fixture tag-push-fail fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/pushfail-build.out" 2>&1; then
  cat "$FIXTURE_BASE/pushfail-build.out" >&2
  fail "push fail fixture build failed"
fi
mkdir -p .git/hooks
cat > .git/hooks/pre-push <<'EOF'
#!/usr/bin/env bash
exit 1
EOF
chmod +x .git/hooks/pre-push
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/tag-push-fail.out" 2>&1; then
  fail "tag succeeded although the push hook rejected it"
fi
assert_contains "$FIXTURE_BASE/tag-push-fail.out" "git push --no-follow-tags origin refs/tags/$tag"
echo "PASS failed tag push prints the exact retry command"
