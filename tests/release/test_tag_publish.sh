#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

configure_github_origin() {
  local work=$1 origin=$2
  git -C "$work" remote set-url origin "https://github.com/zlnew/novalit.git"
  git -C "$work" config url."$origin".insteadOf "https://github.com/zlnew/novalit.git"
}

make_fixture tag-publish fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
version=0.1.0-beta.1
tag="v$version"
archive="dist-release/$version/novalit-$tag-x86_64-unknown-linux-gnu"
gh_log="$FIXTURE_BASE/gh.log"
build_log="$FIXTURE_BASE/build.log"
git_log="$FIXTURE_BASE/git.log"
gh_log_notes="$FIXTURE_BASE/gh-notes.log"

if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_BUILD_LOG="$build_log" bash release.sh build >"$FIXTURE_BASE/build.out" 2>&1; then
  cat "$FIXTURE_BASE/build.out" >&2
  fail "fixture build failed"
fi
[[ -f "$archive" ]] || fail "fixture build did not produce $archive"

git config push.followTags true
git tag -a private-note -m "private local tag"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" >"$FIXTURE_BASE/tag-refused.out" 2>&1; then
  fail "tag succeeded without --confirm"
fi
assert_contains "$FIXTURE_BASE/tag-refused.out" "--confirm"
if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was created without --confirm"
fi
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed without --confirm"
fi

if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" FIXTURE_FAIL_NODE_TEST=1 bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-red.out" 2>&1; then
  fail "tag succeeded with a red check"
fi
assert_contains "$FIXTURE_BASE/tag-red.out" "not green"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed despite red check"
fi

if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_GIT_LOG="$git_log" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/tag.out" 2>&1; then
  cat "$FIXTURE_BASE/tag.out" >&2
  fail "tag --confirm failed"
fi
[[ "$(git -C "$FIXTURE_ORIGIN" cat-file -t "refs/tags/$tag")" == "tag" ]] || fail "tag is not annotated"
assert_eq "$(git rev-parse HEAD)" "$(git -C "$FIXTURE_ORIGIN" rev-parse "refs/tags/$tag^{commit}")" "tag does not point at HEAD"
assert_eq "$(git rev-parse HEAD)" "$(git -C "$FIXTURE_ORIGIN" rev-parse refs/heads/main)" "tag push moved main"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet refs/tags/private-note >/dev/null; then
  fail "tag pushed the private followed tag"
fi
assert_contains "$git_log" "GIT_PUSH:push --no-follow-tags origin refs/tags/$tag"
assert_not_contains "$git_log" "--force"
assert_not_contains "$git_log" "refs/heads/main"
assert_not_contains "$git_log" "push --tags"
assert_not_contains "$git_log" " --tags "
echo "PASS tag --confirm pushes only the annotated release tag even with followTags"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/tag-exists.out" 2>&1; then
  fail "tag succeeded when the local tag already existed"
fi
assert_contains "$FIXTURE_BASE/tag-exists.out" "tag $tag already exists"
echo "PASS tag refuses an existing local tag"

: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version") >"$FIXTURE_BASE/publish-refused.out" 2>&1; then
  fail "publish succeeded without --confirm"
fi
assert_contains "$FIXTURE_BASE/publish-refused.out" "refusing to publish"
[[ ! -s "$gh_log" ]] || fail "gh was called without --confirm"
echo "PASS publish refuses without --confirm after the tag exists"

if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log_notes" GH_REPO=evil/repo bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish.out" 2>&1; then
  cat "$FIXTURE_BASE/publish.out" >&2
  fail "publish --confirm failed"
fi
assert_contains "$gh_log_notes" "GH_ARG:release"
assert_contains "$gh_log_notes" "GH_ARG:create"
assert_contains "$gh_log_notes" "GH_ARG:$tag"
assert_contains "$gh_log_notes" "GH_ARG:--prerelease"
assert_not_contains "$gh_log_notes" "GH_ARG:--latest"
assert_contains "$gh_log_notes" "GH_ARG:--verify-tag"
assert_contains "$gh_log_notes" "GH_ARG:--repo"
assert_contains "$gh_log_notes" "GH_ARG:github.com/zlnew/novalit"
assert_not_contains "$gh_log_notes" "GH_ARG:evil/repo"
assert_contains "$gh_log_notes" "dist-release/$version/novalit-$tag-x86_64-unknown-linux-gnu"
assert_contains "$gh_log_notes" "dist-release/$version/SHA256SUMS.txt"
assert_not_contains "$gh_log_notes" ".build.json"
assert_contains "$gh_log_notes" "The date will be set at release."
assert_contains "$gh_log_notes" "Core lifecycle and triage decisions"
assert_contains "$gh_log_notes" "Beta warning"
assert_contains "$gh_log_notes" "Back up your data before testing."
assert_contains "$gh_log_notes" "sha256sum -c SHA256SUMS.txt"
assert_contains "$gh_log_notes" "shasum -a 256 -c SHA256SUMS.txt"
assert_contains "$gh_log_notes" "chmod +x novalit"
assert_contains "$gh_log_notes" "novalit --version"
assert_contains "$gh_log_notes" "a local build for Linux x86_64 with glibc"
assert_contains "$gh_log_notes" "glibc 2.38"
assert_contains "$gh_log_notes" "GLIBC_2.38"
assert_contains "$gh_log_notes" "install.sh --from-source"
assert_contains "$gh_log_notes" "five official targets were not built"
assert_contains "$gh_log_notes" "x86_64-unknown-linux-musl"
if grep -qE '[a-z]+://[^ ]*@' "$FIXTURE_BASE/publish.out"; then
  fail "publish printed credentials"
fi
echo "PASS publish uses --repo, labelled notes, beta warning and checksum instructions"

: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" FIXTURE_FAIL_NODE_TEST=1 bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-red.out" 2>&1; then
  fail "publish succeeded with a red check"
fi
assert_contains "$FIXTURE_BASE/publish-red.out" "not green"
[[ ! -s "$gh_log" ]] || fail "gh was called with a red check"
echo "PASS publish requires a green check"

printf 'stray\n' > "dist-release/$version/notes-private.env"
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-extra.out" 2>&1; then
  fail "publish accepted a stray file"
fi
assert_contains "$FIXTURE_BASE/publish-extra.out" "unexpected"
[[ ! -s "$gh_log" ]] || fail "gh was called with a stray file"
rm -f "dist-release/$version/notes-private.env"
echo "PASS publish refuses a stray file in dist-release"

cp "$archive" "$FIXTURE_BASE/archive.bak"
cp "dist-release/$version/SHA256SUMS.txt" "$FIXTURE_BASE/sums.bak"
printf 'tampered binary\n' > "$archive"
(cd "dist-release/$version" && sha256sum "novalit-$tag-x86_64-unknown-linux-gnu" > SHA256SUMS.txt)
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-swapped.out" 2>&1; then
  fail "publish accepted a swapped binary with regenerated sums"
fi
assert_contains "$FIXTURE_BASE/publish-swapped.out" "does not match .build.json"
[[ ! -s "$gh_log" ]] || fail "gh was called with a swapped binary"
cp "$FIXTURE_BASE/archive.bak" "$archive"
cp "$FIXTURE_BASE/sums.bak" "dist-release/$version/SHA256SUMS.txt"
printf '\n' >> "dist-release/$version/SHA256SUMS.txt"
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-sums.out" 2>&1; then
  fail "publish accepted a changed SHA256SUMS.txt"
fi
assert_contains "$FIXTURE_BASE/publish-sums.out" "does not match .build.json"
[[ ! -s "$gh_log" ]] || fail "gh was called with changed SHA256SUMS.txt"
cp "$FIXTURE_BASE/sums.bak" "dist-release/$version/SHA256SUMS.txt"
echo "PASS publish re-verifies archive hashes and SHA256SUMS.txt against .build.json"

cp "dist-release/$version/.build.json" "$FIXTURE_BASE/state.bak"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.tree = "0000000000000000000000000000000000000000";
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "dist-release/$version/.build.json"
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-state.out" 2>&1; then
  fail "publish accepted a changed build state"
fi
assert_contains "$FIXTURE_BASE/publish-state.out" "tree moved since build"
[[ ! -s "$gh_log" ]] || fail "gh was called with changed build state"
cp "$FIXTURE_BASE/state.bak" "dist-release/$version/.build.json"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.sha = "0000000000000000000000000000000000000000";
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "dist-release/$version/.build.json"
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-sha-state.out" 2>&1; then
  fail "publish accepted a changed build commit sha"
fi
assert_contains "$FIXTURE_BASE/publish-sha-state.out" "tree moved since build"
[[ ! -s "$gh_log" ]] || fail "gh was called with changed build commit sha"
cp "$FIXTURE_BASE/state.bak" "dist-release/$version/.build.json"
echo "PASS publish verifies build state before uploading"

printf '\nWORKING TREE ONLY\n' >> CHANGELOG.md
: > "$gh_log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-uncommitted.out" 2>&1; then
  fail "publish accepted an uncommitted changelog edit"
fi
[[ ! -s "$gh_log" ]] || fail "gh was called with an uncommitted changelog"
git checkout -- CHANGELOG.md
echo "PASS publish refuses an uncommitted changelog edit"

node - <<'NODE'
import {readFileSync, writeFileSync} from 'node:fs';
let text = readFileSync('CHANGELOG.md', 'utf8');
text = text.replace('## [0.1.0-beta.1]', '## [0.1.0-beta.1]\n\nTAGGED LATER EDIT');
writeFileSync('CHANGELOG.md', text);
NODE
commit_push "$FIXTURE_WORK" "edit changelog after tag"
: > "$gh_log"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$gh_log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-tag-notes.out" 2>&1; then
  cat "$FIXTURE_BASE/publish-tag-notes.out" >&2
  fail "publish failed after main moved to a new commit"
fi
assert_contains "$gh_log" "The date will be set at release."
assert_not_contains "$gh_log" "TAGGED LATER EDIT"
echo "PASS publish reads notes from the tag, not the working copy"

make_fixture tag-env fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
git checkout -q -b evil
printf '\nunreviewed\n' >> README.md
git add README.md
git commit -qm "unreviewed commit"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-env-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-env-build.out" >&2
  fail "evil fixture build failed"
fi
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" NOVALIT_RELEASE_PREPARE_CHECK=1 bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-env.out" 2>&1; then
  fail "prepare env variable let tag bypass the main check"
fi
assert_contains "$FIXTURE_BASE/tag-env.out" "not green"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed for an unmerged commit"
fi
echo "PASS prepare env variable cannot let tag bypass check"

make_fixture tag-stale fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-stale-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-stale-build.out" >&2
  fail "stale fixture build failed"
fi
git clone -q "$FIXTURE_ORIGIN" "$FIXTURE_BASE/other"
git -C "$FIXTURE_BASE/other" config user.name test
git -C "$FIXTURE_BASE/other" config user.email test
printf '\nremote main moved\n' >> "$FIXTURE_BASE/other/README.md"
git -C "$FIXTURE_BASE/other" add README.md
git -C "$FIXTURE_BASE/other" commit -qm "move remote main"
git -C "$FIXTURE_BASE/other" push -q origin main
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-stale.out" 2>&1; then
  fail "tag succeeded with a stale origin/main"
fi
assert_contains "$FIXTURE_BASE/tag-stale.out" "origin main"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed against a stale origin/main"
fi
echo "PASS tag refuses when another clone moved origin main"

make_fixture tag-remote-exists fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-remote-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-remote-build.out" >&2
  fail "remote exists fixture build failed"
fi
git tag -a "$tag" -m "existing remote tag" HEAD
git push -q origin "refs/tags/$tag"
git tag -d "$tag" >/dev/null
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-remote-exists.out" 2>&1; then
  fail "tag succeeded when origin already had the tag"
fi
assert_contains "$FIXTURE_BASE/tag-remote-exists.out" "tag $tag already exists on origin"
echo "PASS tag reports an existing origin tag"

make_fixture tag-lookup-fail fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-lookup-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-lookup-build.out" >&2
  fail "lookup fail fixture build failed"
fi
git remote set-url origin "$FIXTURE_BASE/missing-origin.git"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-lookup.out" 2>&1; then
  fail "tag succeeded when origin tag lookup failed"
fi
assert_contains "$FIXTURE_BASE/tag-lookup.out" "cannot read origin tags"
if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was created locally after the origin lookup failed"
fi
echo "PASS tag fails when the origin tag lookup fails"

make_fixture tag-local-exists fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-local-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-local-build.out" >&2
  fail "local exists fixture build failed"
fi
git tag -a "$tag" -m "local tag only" HEAD
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-local-exists.out" 2>&1; then
  fail "tag succeeded when a local tag existed"
fi
assert_contains "$FIXTURE_BASE/tag-local-exists.out" "tag $tag already exists"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag pushed over an existing local tag"
fi
echo "PASS tag reports an existing local tag"

make_fixture publish-tag-mismatch fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/mismatch-build.out" 2>&1; then
  cat "$FIXTURE_BASE/mismatch-build.out" >&2
  fail "mismatch fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/mismatch-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/mismatch-tag.out" >&2
  fail "mismatch fixture tag failed"
fi
git commit -q --allow-empty -m "new main commit"
git push -q origin main
other_commit=$(git rev-parse HEAD)
git -C "$FIXTURE_ORIGIN" update-ref "refs/tags/$tag" "$other_commit"
: > "$FIXTURE_BASE/mismatch-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/mismatch-gh.log" bash release.sh publish "$version" --confirm) >"$FIXTURE_BASE/publish-mismatch.out" 2>&1; then
  fail "publish succeeded when local and origin tags differed"
fi
assert_contains "$FIXTURE_BASE/publish-mismatch.out" "point at different commits"
[[ ! -s "$FIXTURE_BASE/mismatch-gh.log" ]] || fail "gh was called with mismatched tags"
echo "PASS publish refuses when local and origin tags point at different commits"

make_fixture tag-moved fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/tag-moved-build.out" 2>&1; then
  cat "$FIXTURE_BASE/tag-moved-build.out" >&2
  fail "tag moved fixture build failed"
fi
printf '\nnew commit after build\n' >> README.md
commit_push "$FIXTURE_WORK" "move after build"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm) >"$FIXTURE_BASE/tag-moved.out" 2>&1; then
  fail "tag succeeded after the tree moved since build"
fi
assert_contains "$FIXTURE_BASE/tag-moved.out" "moved since build"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed after the tree moved since build"
fi
echo "PASS tag refuses when the tree moved since build"

make_fixture stable-publish fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
(
  export PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/stable.log"
  git -C "$FIXTURE_ORIGIN" tag v0.1.0-rc.1 main
  bash release.sh prepare 0.1.0
  git switch -q main
  git merge -q --ff-only release/v0.1.0
  git push -q origin main
  bash release.sh build
  git -C "$FIXTURE_ORIGIN" tag -d v0.1.0-rc.1
  git -C "$FIXTURE_ORIGIN" tag v0.1.1-beta.1 main
  if bash release.sh tag 0.1.0 --confirm >"$FIXTURE_BASE/no-rc.log" 2>&1; then
    fail "tag accepted stable without its own beta or rc on origin"
  fi
  assert_contains "$FIXTURE_BASE/no-rc.log" "beta or rc tag for 0.1.0 on origin"
  git -C "$FIXTURE_ORIGIN" tag v0.1.0-rc.1 main
  bash release.sh tag 0.1.0 --confirm
  git -C "$FIXTURE_ORIGIN" tag -d v0.1.0-rc.1
  if bash release.sh publish 0.1.0 --confirm >"$FIXTURE_BASE/no-rc-publish.log" 2>&1; then
    fail "publish accepted stable after the rc tag was removed"
  fi
  assert_contains "$FIXTURE_BASE/no-rc-publish.log" "beta or rc tag for 0.1.0 on origin"
  git -C "$FIXTURE_ORIGIN" tag v0.1.0-rc.1 main
  bash release.sh publish 0.1.0 --confirm
  assert_contains "$GH_LOG" "GH_ARG:--latest"
  assert_not_contains "$GH_LOG" "GH_ARG:--prerelease"
  assert_not_contains "$GH_LOG" "Beta warning"
  assert_contains "$GH_LOG" "Back up your database before you upgrade."
)
echo "PASS stable tag rechecks origin and publish marks it latest"
