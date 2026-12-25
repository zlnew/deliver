#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

make_fixture tag-publish fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
version=0.1.0-beta.1
tag="v$version"
archive="dist-release/$version/deliver-$tag-x86_64-unknown-linux-gnu"
gh_log="$FIXTURE_BASE/gh.log"
build_log="$FIXTURE_BASE/build.log"

if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_BUILD_LOG="$build_log" bash release.sh build >"$FIXTURE_BASE/build.out" 2>&1; then
  cat "$FIXTURE_BASE/build.out" >&2
  fail "fixture build failed"
fi
[[ -f "$archive" ]] || fail "fixture build did not produce $archive"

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

if GH_LOG="$gh_log" PATH="$FIXTURE_BIN:$PATH" bash release.sh publish "$version" >"$FIXTURE_BASE/publish-refused.out" 2>&1; then
  fail "publish succeeded without --confirm"
fi
assert_contains "$FIXTURE_BASE/publish-refused.out" "--confirm"
[[ ! -s "$gh_log" ]] || fail "gh was called without --confirm"

if ! PATH="$FIXTURE_BIN:$PATH" FIXTURE_FAIL_PUBLIC_AUDIT=1 bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/tag-red.out" 2>&1; then
  :
else
  fail "tag succeeded with a red public audit"
fi
assert_contains "$FIXTURE_BASE/tag-red.out" "not green"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed despite red check"
fi

if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/tag.out" 2>&1; then
  cat "$FIXTURE_BASE/tag.out" >&2
  fail "tag --confirm failed"
fi
[[ "$(git -C "$FIXTURE_ORIGIN" cat-file -t "refs/tags/$tag")" == "tag" ]] || fail "tag is not annotated"
assert_eq "$(git -C "$FIXTURE_WORK" rev-parse HEAD)" \
  "$(git -C "$FIXTURE_ORIGIN" rev-parse "refs/tags/$tag^{commit}")" "tag does not point at HEAD"
assert_eq "$(git -C "$FIXTURE_WORK" rev-parse HEAD)" \
  "$(git -C "$FIXTURE_ORIGIN" rev-parse refs/heads/main)" "tag push moved main"

if PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/tag-exists.out" 2>&1; then
  fail "tag succeeded when the tag already existed"
fi
assert_contains "$FIXTURE_BASE/tag-exists.out" "already exists"

if ! GH_LOG="$gh_log" PATH="$FIXTURE_BIN:$PATH" bash release.sh publish "$version" --confirm >"$FIXTURE_BASE/publish.out" 2>&1; then
  cat "$FIXTURE_BASE/publish.out" >&2
  fail "publish --confirm failed"
fi
assert_contains "$gh_log" "GH_ARG:release"
assert_contains "$gh_log" "GH_ARG:create"
assert_contains "$gh_log" "GH_ARG:$tag"
assert_contains "$gh_log" "GH_ARG:--prerelease"
assert_contains "$gh_log" "GH_ARG:--verify-tag"
assert_contains "$gh_log" "dist-release/$version/deliver-$tag-x86_64-unknown-linux-gnu"
assert_contains "$gh_log" "dist-release/$version/SHA256SUMS.txt"
assert_not_contains "$gh_log" ".build.json"
assert_contains "$gh_log" "The date will be set at release."
assert_contains "$gh_log" "Core lifecycle and triage decisions"
assert_contains "$gh_log" "Built locally: x86_64-unknown-linux-gnu"
assert_contains "$gh_log" "installed from source"
assert_contains "$gh_log" "x86_64-unknown-linux-musl"
if grep -qE '[a-z]+://[^ ]*@' "$FIXTURE_BASE/publish.out"; then
  fail "publish printed credentials"
fi

make_fixture tag-moved fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/moved-build.out" 2>&1; then
  cat "$FIXTURE_BASE/moved-build.out" >&2
  fail "moved fixture build failed"
fi
printf '\nnew commit\n' >> README.md
commit_push "$FIXTURE_WORK" "move after build"
if PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm >"$FIXTURE_BASE/moved.out" 2>&1; then
  fail "tag succeeded after the tree moved"
fi
assert_contains "$FIXTURE_BASE/moved.out" "moved since build"
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was pushed after the tree moved"
fi

echo "PASS tag and publish confirmation, tag creation, notes and guards"
