# Shared helpers for the release.sh tests. Every write stays under the user's home.
set -euo pipefail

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
  FIXTURE_TMP=$base/scratch
}

commit_push() {
  local work=$1 message=$2
  git -C "$work" add -A
  git -C "$work" commit -qm "$message"
  git -C "$work" push -q origin main
}

install_check_stubs() {
  local bin=$1
  cat > "$bin/cargo" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${FIXTURE_CARGO_LOG:-}" ]]; then
  printf 'cargo %s\n' "$*" >> "$FIXTURE_CARGO_LOG"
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
  cat > "$bin/cargo" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ -n "${FIXTURE_BUILD_LOG:-}" ]]; then
  printf 'ARGS %s\n' "$*" >> "$FIXTURE_BUILD_LOG"
  printf 'RUSTFLAGS=%s\n' "${RUSTFLAGS:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'CANARY=%s\n' "${DELIVER_RELEASE_CANARY:-}" >> "$FIXTURE_BUILD_LOG"
  printf 'TARGET_DIR=%s\n' "${CARGO_TARGET_DIR:-}" >> "$FIXTURE_BUILD_LOG"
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
  printf '#!/bin/sh\necho deliver fixture\n' > "$dir/deliver"
  chmod 0755 "$dir/deliver"
fi
exit 0
EOF
  cat > "$bin/rustc" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" -vV "* || " $* " == *" --version "* ]]; then
  printf 'rustc 1.100.1 (stub)\nhost: x86_64-unknown-linux-gnu\n'
fi
exit 0
EOF
  cat > "$bin/rustup" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "target" && "${2:-}" == "list" ]]; then
  printf 'x86_64-unknown-linux-gnu\n'
fi
exit 0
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
  chmod +x "$bin/cargo" "$bin/rustc" "$bin/rustup" "$bin/npm" "$bin/gh"
}
