#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

if [[ "${RELEASE_TEST_NESTED:-}" == "1" ]]; then
  if [[ -n "${GIT_DIR:-}" || -n "${GIT_WORK_TREE:-}" ]]; then
    fail "nested run kept GIT_DIR or GIT_WORK_TREE"
  fi
  make_fixture safety-nested fast
  assert_fixture_gh
  if [[ "${GH}" != "$SCRATCH/"* ]]; then
    fail "nested run did not keep GH inside test scratch: ${GH}"
  fi
  echo "PASS nested suite ignores caller GIT_DIR and uses the fixture GH stub"
  exit 0
fi

make_fixture safety fast
assert_fixture_gh
echo "PASS fixture exports its own GH stub"

decoy_gh="$HOME/.cache/novalit-release-test/decoy-gh-$$"
decoy_marker="$FIXTURE_BASE/decoy-gh-marker"
cleanup_safety() {
  rm -f "$decoy_gh"
}
trap cleanup_safety EXIT
cat > "$decoy_gh" <<EOF
#!/usr/bin/env bash
printf 'called\n' > "$decoy_marker"
exit 0
EOF
chmod +x "$decoy_gh"

if ( export GH="$FIXTURE_BASE/decoy-inside"; assert_fixture_gh ) >/dev/null 2>&1; then
  fail "GH guard accepted a path outside the fixture bin"
fi
echo "PASS GH guard rejects a path outside the fixture bin"

if (cd "$REPO_ROOT" && GH="$decoy_gh" RELEASE_TEST_NESTED=1 bash "$here/run.sh" test_safety.sh) >"$FIXTURE_BASE/gh-guard.log" 2>&1; then
  fail "suite did not abort when GH pointed outside test scratch"
fi
assert_contains "$FIXTURE_BASE/gh-guard.log" "refusing GH outside"
if [[ -f "$decoy_marker" ]]; then
  fail "suite called the external GH decoy"
fi
echo "PASS suite aborts when GH points outside test scratch"

decoy_repo="$FIXTURE_BASE/git-decoy"
mkdir -p "$decoy_repo"
git -C "$decoy_repo" init -q -b main
git -C "$decoy_repo" config user.name test
git -C "$decoy_repo" config user.email test
printf 'base\n' > "$decoy_repo/file"
git -C "$decoy_repo" add file
git -C "$decoy_repo" commit -qm "decoy base"
before_head=$(git -C "$decoy_repo" rev-parse HEAD)
before_refs=$(git -C "$decoy_repo" show-ref)
before_status=$(git -C "$decoy_repo" status --porcelain)
if ! (cd "$REPO_ROOT" && env -u GH GIT_DIR="$decoy_repo/.git" GIT_WORK_TREE="$decoy_repo" RELEASE_TEST_NESTED=1 bash "$here/run.sh" test_safety.sh) >"$FIXTURE_BASE/git-guard.log" 2>&1; then
  cat "$FIXTURE_BASE/git-guard.log" >&2
  fail "nested suite failed with GIT_DIR set"
fi
assert_eq "$before_head" "$(git -C "$decoy_repo" rev-parse HEAD)" "GIT_DIR test moved decoy HEAD"
assert_eq "$before_refs" "$(git -C "$decoy_repo" show-ref)" "GIT_DIR test changed decoy refs"
assert_eq "$before_status" "$(git -C "$decoy_repo" status --porcelain)" "GIT_DIR test changed decoy working tree"
echo "PASS suite ignores caller GIT_DIR and leaves a scratch repo untouched"
