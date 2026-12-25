#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

expect_failed_step() {
  local label=$1 description=$2
  shift 2
  local log="$FIXTURE_BASE/check.log"
  if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env "$@" bash release.sh check) >"$log" 2>&1; then
    cat "$log" >&2
    fail "$description: check should have failed"
  fi
  if ! grep -qE "^FAILED +${label}( |$)" "$log"; then
    cat "$log" >&2
    fail "$description: expected FAILED step $label"
  fi
  echo "PASS $description"
}

make_fixture check-green fast
install_check_stubs "$FIXTURE_BIN"
log="$FIXTURE_BASE/check.log"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh check) >"$log" 2>&1; then
  cat "$log" >&2
  fail "green fixture check should pass"
fi
for label in branch version ui-dist cargo-fmt cargo-clippy cargo-test node-test ui-gate trace public-audit secret-scan; do
  if ! grep -qE "^ok +${label}( |$)" "$log"; then
    cat "$log" >&2
    fail "expected ok step $label in green check"
  fi
done
if grep -q '^FAILED' "$log"; then
  cat "$log" >&2
  fail "green check printed FAILED"
fi
echo "PASS check green fixture"

make_fixture check-dirty fast
install_check_stubs "$FIXTURE_BIN"
printf 'dirty\n' >> "$FIXTURE_WORK/README.md"
expect_failed_step branch "dirty tree"

make_fixture check-branch fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" checkout -q -b other
expect_failed_step branch "wrong branch"

make_fixture check-origin fast
install_check_stubs "$FIXTURE_BIN"
printf '\nlocal only\n' >> "$FIXTURE_WORK/README.md"
git -C "$FIXTURE_WORK" add README.md
git -C "$FIXTURE_WORK" commit -qm "local only"
expect_failed_step branch "main differs from origin/main"

make_fixture check-version fast
install_check_stubs "$FIXTURE_BIN"
sed -i 's/^version = "0\.1\.0-beta\.1"/version = "0.1.0-beta.9"/' "$FIXTURE_WORK/Cargo.toml"
commit_push "$FIXTURE_WORK" "wrong workspace version"
expect_failed_step version "version mismatch"

make_fixture check-changelog fast
install_check_stubs "$FIXTURE_BIN"
sed -i 's/^## \[0\.1\.0-beta\.1\]/## [0.1.0-beta.9]/' "$FIXTURE_WORK/CHANGELOG.md"
commit_push "$FIXTURE_WORK" "missing changelog section"
expect_failed_step version "changelog section missing"

make_fixture check-dist fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step ui-dist "ui/dist mismatch" FIXTURE_STALE_DIST=1
if [[ -n "$(git -C "$FIXTURE_WORK" status --porcelain -- ui/dist)" ]]; then
  fail "check left ui/dist dirty after detecting a mismatch"
fi

make_fixture check-fmt fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step cargo-fmt "cargo fmt failure" FIXTURE_FAIL_CARGO=fmt

make_fixture check-clippy fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step cargo-clippy "cargo clippy failure" FIXTURE_FAIL_CARGO=clippy

make_fixture check-test fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step cargo-test "cargo test failure" FIXTURE_FAIL_CARGO=test

make_fixture check-node fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step node-test "node test failure" FIXTURE_FAIL_NODE_TEST=1

make_fixture check-ui-gate fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step ui-gate "ui-gate failure" FIXTURE_FAIL_UI_GATE=1

make_fixture check-trace fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step trace "trace failure" FIXTURE_FAIL_TRACE=1

make_fixture check-audit fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step public-audit "public audit failure" FIXTURE_FAIL_PUBLIC_AUDIT=1

make_fixture check-secret fast
install_check_stubs "$FIXTURE_BIN"
cat > "$FIXTURE_WORK/ci/secret-scan.sh" <<'EOF'
#!/usr/bin/env bash
echo "stub secret scan failure" >&2
exit 1
EOF
commit_push "$FIXTURE_WORK" "add failing secret scan"
expect_failed_step secret-scan "secret scan failure"
