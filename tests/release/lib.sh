# Shared helpers for the release.sh tests. Every write stays under the user's home.
set -euo pipefail

# A git hook can export GIT_DIR/GIT_WORK_TREE; never let tests touch the caller's repo.
unset $(git rev-parse --local-env-vars) 2>/dev/null || true

: "${REPO_ROOT:?run through tests/release/run.sh}"
: "${SCRATCH:?run through tests/release/run.sh}"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_contains() {
  local file=$1 needle=$2
  grep -qF -- "$needle" "$file" || {
    echo "--- $file ---" >&2
    cat "$file" >&2
    fail "expected to find: $needle"
  }
}

assert_not_contains() {
  local file=$1 needle=$2
  if grep -qF -- "$needle" "$file"; then
    echo "--- $file ---" >&2
    cat "$file" >&2
    fail "did not expect to find: $needle"
  fi
}

assert_eq() {
  local expected=$1 actual=$2 message=$3
  [[ "$expected" == "$actual" ]] || fail "$message (expected '$expected', got '$actual')"
}

assert_fixture_gh() {
  if [[ "${GH:-}" != "$FIXTURE_BIN/gh" ]]; then
    echo "FAIL: refusing GH outside fixture bin: '${GH:-}' (expected '$FIXTURE_BIN/gh')" >&2
    return 1
  fi
}

write_fixture_settings() {
  local file=$1
  cat > "$file" <<'EOF'
{
  "visibility": "private",
  "defaultBranch": "main",
  "branchProtected": true,
  "requiredReviews": 1,
  "requiredChecks": ["release-readiness"],
  "codeowners": [".github/workflows/**", "ci/**"],
  "protectedTags": "v*",
  "releaseProtected": true,
  "releaseReviewers": 1,
  "dependabot": true,
  "secretScanning": true,
  "pushProtection": true,
  "actionsDefault": "read",
  "prSecretsDisabled": true
}
EOF
}

make_fixture() {
  local name=$1 mode=${2:-plain}
  local base="$SCRATCH/$name"
  local work="$base/work"
  local bin="$base/bin"
  rm -rf "$base"
  mkdir -p "$work" "$bin" "$base/scratch"
  (
    cd "$REPO_ROOT"
    git ls-files -z --cached --others --exclude-standard | tar --null -T - -cf -
  ) | (cd "$work" && tar -xf -)
  write_fixture_settings "$base/settings.json"
  if [[ "$mode" == fast ]]; then
    rm -f "$work"/ci/*.test.mjs
    cat > "$work/ci/fixture.test.mjs" <<'EOF'
import test from 'node:test';
import assert from 'node:assert/strict';
test('fixture test', () => {
  if (process.env.FIXTURE_FAIL_NODE_TEST === '1') assert.fail('stub node test failure');
});
EOF
    cat > "$work/ci/ui-gate.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${FIXTURE_FAIL_UI_GATE:-}" == "1" ]]; then
  echo "stub ui-gate failure" >&2
  exit 1
fi
if [[ "${FIXTURE_DIRTY_UI_GATE:-}" == "1" ]]; then
  printf '\n<!-- ui gate rebuilt dist -->\n' >> ui/dist/index.html
fi
if [[ -n "${FIXTURE_SWAP_TARGET:-}" && -f "${FIXTURE_SWAP_TARGET}" ]]; then
  printf 'swapped during check\n' > "${FIXTURE_SWAP_TARGET}"
fi
echo "stub ui-gate ok"
EOF
    cat > "$work/ci/trace.mjs" <<'EOF'
if (process.env.FIXTURE_FAIL_TRACE === '1') {
  console.error('stub trace failure');
  process.exit(1);
}
console.log('stub trace ok');
EOF
    cat > "$work/ci/public-audit.mjs" <<'EOF'
import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--history') && args.includes('--json')) {
  if (process.env.FIXTURE_BAD_SECRET_SCAN === '1') {
    console.error('stub audit crashed before reporting');
    process.exit(2);
  }
  if (process.env.FIXTURE_FAIL_SECRET_SCAN === '1') {
    console.log(JSON.stringify({ ready: false, findings: [{ class: 'secret', location: 'history:stub:1', excerpt: '[redacted]' }] }));
    process.exit(1);
  }
  console.log(JSON.stringify({ ready: true, findings: [] }));
  process.exit(0);
}
const settingsIndex = args.indexOf('--settings');
if (settingsIndex < 0 || !args[settingsIndex + 1] || !existsSync(args[settingsIndex + 1])) {
  console.log('settings missing: pass --settings <file>');
  process.exit(1);
}
if (process.env.FIXTURE_FAIL_PUBLIC_AUDIT === '1') {
  console.log('HEAD NOT READY');
  console.log('stub public audit failure');
  process.exit(1);
}
console.log('READY');
EOF
  fi
  git -C "$work" init -q -b main
  git -C "$work" config user.name test
  git -C "$work" config user.email test
  git -C "$work" add -A
  git -C "$work" commit -qm "fixture base"
  git init -q --bare "$base/origin.git"
  git -C "$work" remote add origin "$base/origin.git"
  git -C "$work" push -q -u origin main
  FIXTURE_BASE=$base
  FIXTURE_WORK=$work
  FIXTURE_BIN=$bin
  FIXTURE_ORIGIN=$base/origin.git
  FIXTURE_SCRATCH=$base/scratch
  FIXTURE_SETTINGS=$base/settings.json
  FIXTURE_SETTINGS_REL=../settings.json
  export GH="$FIXTURE_BIN/gh"
  while IFS= read -r name; do
    unset "$name" || true
  done < <(compgen -e | grep '^GH_' || true)
  unset GH_TOKEN GITHUB_TOKEN GH_REPO GH_HOST GITHUB_ENTERPRISE_TOKEN GH_ENTERPRISE_TOKEN 2>/dev/null || true
  unset RELEASE_SETTINGS 2>/dev/null || true
  assert_fixture_gh
}

commit_push() {
  local work=$1 message=$2
  git -C "$work" add -A
  git -C "$work" commit -qm "$message"
  git -C "$work" push -q origin main
}

install_git_spy() {
  local bin=$1
  local real_git
  real_git=$(command -v git)
  cat > "$bin/git" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "push" && -n "\${FIXTURE_GIT_LOG:-}" ]]; then
  printf 'GIT_PUSH:%s\n' "\$*" >> "\$FIXTURE_GIT_LOG"
fi
if [[ "\${1:-}" == "ls-remote" ]]; then
  if [[ "\${FIXTURE_GIT_WARN:-}" == "1" ]]; then
    printf 'warning: test stderr must not be parsed as data\n' >&2
    printf '2222222222222222222222222222222222222222\trefs/heads/main\n' >&2
  fi
  if [[ "\${FIXTURE_GIT_DECOY_REF:-}" == "1" ]]; then
    printf '0000000000000000000000000000000000000000\trefs/tags/v0.1.0-beta.1-extra\n'
    printf '1111111111111111111111111111111111111111\trefs/heads/main-other\n'
  fi
fi
exec "$real_git" "\$@"
EOF
  chmod +x "$bin/git"
}

install_check_stubs() {
  local bin=$1
  install_git_spy "$bin"
  cat > "$bin/cargo" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${FIXTURE_CARGO_LOG:-}" ]]; then
  printf 'cargo %s TMPDIR=%s\n' "$*" "${TMPDIR:-}" >> "$FIXTURE_CARGO_LOG"
fi
case "${FIXTURE_FAIL_CARGO:-}" in
  fmt)
    if [[ " $* " == *" fmt "* ]]; then echo "stub cargo fmt failure" >&2; exit 1; fi
    ;;
  clippy)
    if [[ " $* " == *" clippy "* ]]; then echo "stub cargo clippy failure" >&2; exit 1; fi
    ;;
  test)
    if [[ " $* " == *" test "* ]]; then echo "stub cargo test failure" >&2; exit 1; fi
    ;;
  build)
    if [[ " $* " == *" build "* ]]; then echo "stub cargo build failure" >&2; exit 1; fi
    ;;
esac
exit 0
EOF
  cat > "$bin/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${FIXTURE_STALE_DIST:-}" == "1" && " $* " == *" run build "* ]]; then
  printf '\n<!-- stale build -->\n' >> ui/dist/index.html
fi
exit 0
EOF
  chmod +x "$bin/cargo" "$bin/npm"
}

install_build_stubs() {
  local bin=$1
  install_git_spy "$bin"
  cat > "$bin/cargo" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${FIXTURE_BUILD_LOG:-}" ]]; then
  printf 'ARGS %s\n' "$*" >> "$FIXTURE_BUILD_LOG"
  printf 'RUSTFLAGS=%s\n' "${RUSTFLAGS:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'CANARY=%s\n' "${DELIVER_RELEASE_CANARY:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'TARGET_DIR=%s\n' "${CARGO_TARGET_DIR:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'CC=%s\n' "${CC:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'TMPDIR=%s\n' "${TMPDIR:-}" >> "$FIXTURE_BUILD_LOG"
fi
if [[ "${FIXTURE_FAIL_BUILD:-}" == "1" && " $* " == *" build "* ]]; then
  echo "stub cargo build failure" >&2
  exit 1
fi
if [[ " $* " == *" build "* ]]; then
  target=""
  args=("$@")
  for ((i = 0; i < ${#args[@]}; i++)); do
    if [[ "${args[i]}" == "--target" ]]; then
      target="${args[i + 1]:-}"
    fi
  done
  [[ -n "$target" ]] || { echo "stub cargo: missing --target" >&2; exit 1; }
  dir="${CARGO_TARGET_DIR:?}/$target/release"
  mkdir -p "$dir"
  content="deliver fixture"
  if [[ "${FIXTURE_DIFFER_RUN:-}" == "1" ]]; then
    content="$content ${CARGO_TARGET_DIR:-}"
  fi
  if [[ "${FIXTURE_CANARY:-}" == "1" ]]; then
    content="DELIVER_RELEASE_CANARY";
  fi
  printf '#!/bin/sh\n# %s\necho deliver fixture\n' "$content" > "$dir/deliver"
  chmod 0755 "$dir/deliver"
fi
exit 0
EOF
  cat > "$bin/rustc" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" -vV "* || " $* " == *" --version "* ]]; then
  printf 'rustc 1.100.1 (stub)\nhost: %s\n' "${FIXTURE_HOST_TARGET:-x86_64-unknown-linux-gnu}"
fi
exit 0
EOF
  cat > "$bin/rustup" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "target" && "${2:-}" == "list" ]]; then
  printf '%b\n' "${FIXTURE_INSTALLED_TARGETS:-x86_64-unknown-linux-gnu}"
fi
exit 0
EOF
  cat > "$bin/objdump" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '0000000000000000 g    DF .text 0000000000000010 deliver GLIBC_2.38\n'
EOF
  cat > "$bin/readelf" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'GLIBC_2.38\n'
EOF
  cat > "$bin/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
exit 0
EOF
  cat > "$bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
log="${GH_LOG:?}"
printf 'GH_ARG:%s\n' "$@" >> "$log"
prev=""
for a in "$@"; do
  if [[ "$prev" == "--notes-file" && -f "$a" ]]; then
    printf 'NOTES_BEGIN\n' >> "$log"
    cat "$a" >> "$log"
    printf '\nNOTES_END\n' >> "$log"
  fi
  prev="$a"
done
exit 0
EOF
  chmod +x "$bin/cargo" "$bin/rustc" "$bin/rustup" "$bin/objdump" "$bin/readelf" "$bin/npm" "$bin/gh"
}
