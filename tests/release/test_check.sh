#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

expect_failed_step() {
  local label=$1 description=$2
  shift 2
  local log="$FIXTURE_BASE/check.log"
  if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS "$@" RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh check) >"$log" 2>&1; then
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
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS bash release.sh check --settings "$FIXTURE_SETTINGS") >"$log" 2>&1; then
  cat "$log" >&2
  fail "green fixture check with --settings should pass"
fi
for label in branch version cargo-fmt cargo-clippy cargo-test ui-gate node-test ui-dist trace public-audit secret-scan; do
  if ! grep -qE "^ok +${label}( |$)" "$log"; then
    cat "$log" >&2
    fail "expected ok step $label in green check"
  fi
done
if grep -q '^FAILED' "$log"; then
  cat "$log" >&2
  fail "green check printed FAILED"
fi
echo "PASS check green fixture with --settings"

if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh check) >"$FIXTURE_BASE/check-env.log" 2>&1; then
  cat "$FIXTURE_BASE/check-env.log" >&2
  fail "green check with RELEASE_SETTINGS env should pass"
fi
echo "PASS check green fixture with RELEASE_SETTINGS env"

if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS bash release.sh check) >"$FIXTURE_BASE/check-no-settings.log" 2>&1; then
  fail "check passed without settings"
fi
assert_contains "$FIXTURE_BASE/check-no-settings.log" "FAILED  public-audit"
assert_contains "$FIXTURE_BASE/check-no-settings.log" "settings missing"
echo "PASS check fails clearly when settings are missing"

make_fixture check-tmpdir fast
install_check_stubs "$FIXTURE_BIN"
tmp_log="$FIXTURE_BASE/cargo.log"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" FIXTURE_CARGO_LOG="$tmp_log" bash release.sh check) >"$FIXTURE_BASE/check-tmp.log" 2>&1; then
  cat "$FIXTURE_BASE/check-tmp.log" >&2
  fail "check with TMPDIR logging failed"
fi
assert_contains "$tmp_log" "TMPDIR=$FIXTURE_WORK/dist-release/"
echo "PASS check sets TMPDIR inside the ignored repo scratch"

make_fixture check-dirty-gate fast
install_check_stubs "$FIXTURE_BIN"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" FIXTURE_DIRTY_UI_GATE=1 bash release.sh check) >"$FIXTURE_BASE/check-dirty-gate.log" 2>&1; then
  fail "check passed after ui-gate dirtied ui/dist"
fi
assert_contains "$FIXTURE_BASE/check-dirty-gate.log" "FAILED  ui-dist"
assert_contains "$FIXTURE_BASE/check-dirty-gate.log" "ui/dist changed"
if [[ -n "$(git -C "$FIXTURE_WORK" status --porcelain -- ui/dist)" ]]; then
  fail "check left ui/dist dirty after restoring it"
fi
echo "PASS check detects ui-gate changing ui/dist and restores it"

make_fixture check-dirty fast
install_check_stubs "$FIXTURE_BIN"
printf 'dirty\n' >> "$FIXTURE_WORK/README.md"
expect_failed_step branch "dirty tree"

make_fixture check-branch fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" checkout -q -b other
expect_failed_step branch "wrong branch"

make_fixture check-prepare-env fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" checkout -q -b evil
printf '\nunreviewed\n' >> "$FIXTURE_WORK/README.md"
git -C "$FIXTURE_WORK" add README.md
git -C "$FIXTURE_WORK" commit -qm "unreviewed"
expect_failed_step branch "prepare env variable cannot bypass check branch" DELIVER_RELEASE_PREPARE_CHECK=1

make_fixture check-origin fast
install_check_stubs "$FIXTURE_BIN"
printf '\nlocal only\n' >> "$FIXTURE_WORK/README.md"
git -C "$FIXTURE_WORK" add README.md
git -C "$FIXTURE_WORK" commit -qm "local only"
expect_failed_step branch "main differs from origin/main"

make_fixture check-stale-origin fast
install_check_stubs "$FIXTURE_BIN"
git clone -q "$FIXTURE_ORIGIN" "$FIXTURE_BASE/other"
git -C "$FIXTURE_BASE/other" config user.name test
git -C "$FIXTURE_BASE/other" config user.email test
printf '\nremote moved\n' >> "$FIXTURE_BASE/other/README.md"
git -C "$FIXTURE_BASE/other" add README.md
git -C "$FIXTURE_BASE/other" commit -qm "other clone moved main"
git -C "$FIXTURE_BASE/other" push -q origin main
expect_failed_step branch "stale local origin/main is detected with ls-remote"
assert_contains "$FIXTURE_BASE/check.log" "origin main"

make_fixture check-version fast
install_check_stubs "$FIXTURE_BIN"
sed -i 's/^version = "0\.1\.0-beta\.1"/version = "0.1.0-beta.9"/' "$FIXTURE_WORK/Cargo.toml"
commit_push "$FIXTURE_WORK" "wrong workspace version"
expect_failed_step version "version mismatch"

make_fixture check-ui-version fast
install_check_stubs "$FIXTURE_BIN"
node -e 'const fs=require("fs"); const p="'$FIXTURE_WORK'/ui/package.json"; const d=JSON.parse(fs.readFileSync(p,"utf8")); d.version="0.1.0-beta.9"; fs.writeFileSync(p, JSON.stringify(d,null,2)+"\n");'
commit_push "$FIXTURE_WORK" "wrong ui package version"
expect_failed_step version "ui/package.json version mismatch"
assert_contains "$FIXTURE_BASE/check.log" "ui/package.json"

make_fixture check-ui-missing fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" rm -q ui/package.json
commit_push "$FIXTURE_WORK" "remove ui package json"
expect_failed_step version "missing ui/package.json fails clearly"
assert_contains "$FIXTURE_BASE/check.log" "ui/package.json"

make_fixture check-ui-lock fast
install_check_stubs "$FIXTURE_BIN"
node -e 'const fs=require("fs"); const p="'$FIXTURE_WORK'/ui/package-lock.json"; const lock=JSON.parse(fs.readFileSync(p,"utf8")); lock.packages[""].version="0.1.0-beta.9"; fs.writeFileSync(p, JSON.stringify(lock,null,2)+"\n");'
commit_push "$FIXTURE_WORK" "wrong ui package lock root version"
expect_failed_step version "ui/package-lock.json version mismatch"
assert_contains "$FIXTURE_BASE/check.log" "ui/package-lock.json"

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
expect_failed_step secret-scan "public audit history secret finding fails secret-scan" FIXTURE_FAIL_SECRET_SCAN=1
assert_contains "$FIXTURE_BASE/check.log" "secret finding"

make_fixture check-secret-bad fast
install_check_stubs "$FIXTURE_BIN"
expect_failed_step secret-scan "broken history scanner fails secret-scan" FIXTURE_BAD_SECRET_SCAN=1
assert_contains "$FIXTURE_BASE/check.log" "failed"

make_fixture check-secret-script fast
install_check_stubs "$FIXTURE_BIN"
cat > "$FIXTURE_WORK/ci/secret-scan.sh" <<'EOF'
#!/usr/bin/env bash
echo "stub secret scan failure" >&2
exit 1
EOF
commit_push "$FIXTURE_WORK" "add failing secret scan"
expect_failed_step secret-scan "dedicated secret scan failure"

make_fixture check-secret-missing fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" rm -q ci/public-audit.mjs
commit_push "$FIXTURE_WORK" "remove public audit"
expect_failed_step secret-scan "missing scanner fails secret-scan with reason"
assert_contains "$FIXTURE_BASE/check.log" "no history secret scanner"

make_fixture check-real-audit fast
install_check_stubs "$FIXTURE_BIN"
cp "$REPO_ROOT/ci/public-audit.mjs" "$FIXTURE_WORK/ci/public-audit.mjs"
commit_push "$FIXTURE_WORK" "restore real public audit"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS bash release.sh check --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/check-real-audit.log" 2>&1; then
  fail "real public audit should fail on the repository findings"
fi
assert_contains "$FIXTURE_BASE/check-real-audit.log" "FAILED  public-audit"
assert_contains "$FIXTURE_BASE/check-real-audit.log" "visibility PASS"
assert_not_contains "$FIXTURE_BASE/check-real-audit.log" "visibility UNKNOWN"
assert_contains "$FIXTURE_BASE/check-real-audit.log" "FAILED  secret-scan"
assert_contains "$FIXTURE_BASE/check-real-audit.log" "secret finding"
echo "PASS real public-audit receives --settings and history secret scan runs"

make_fixture check-broken-index fast
install_check_stubs "$FIXTURE_BIN"
printf '\nuncommitted edit\n' >> "$FIXTURE_WORK/README.md"
printf 'broken index\n' > "$FIXTURE_WORK/.git/index"
expect_failed_step branch "broken git index fails check branch" FIXTURE_GIT_WARN=0
assert_contains "$FIXTURE_BASE/check.log" "git status failed: "

make_fixture check-hidden-untracked fast
install_check_stubs "$FIXTURE_BIN"
git -C "$FIXTURE_WORK" config status.showUntrackedFiles no
printf '<!doctype html>\n' > "$FIXTURE_WORK/ui/dist/evil.html"
expect_failed_step branch "showUntrackedFiles=no does not hide untracked ui/dist"
assert_contains "$FIXTURE_BASE/check.log" "ui/dist/evil.html"
assert_contains "$FIXTURE_BASE/check.log" "working tree is not clean"

make_fixture check-lsremote-stderr fast
install_check_stubs "$FIXTURE_BIN"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" FIXTURE_GIT_WARN=1 FIXTURE_GIT_DECOY_REF=1 bash release.sh check) >"$FIXTURE_BASE/check-lsremote.log" 2>&1; then
  cat "$FIXTURE_BASE/check-lsremote.log" >&2
  fail "check failed when ls-remote wrote stderr or decoy refs"
fi
assert_contains "$FIXTURE_BASE/check-lsremote.log" "ok      branch"
echo "PASS ls-remote stderr and decoy refs do not break check branch"
