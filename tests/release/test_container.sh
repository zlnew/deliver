#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"
make_fixture container fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
cat > "$FIXTURE_BIN/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == info ]] && exit 0
echo "$*" >> "$LOG"
for arg in "$@"; do
  case "$arg" in
    *:/out) dir=${arg%:/out} ;;
  esac
done
mkdir -p "$dir/x86_64-unknown-linux-musl/release"
echo binary > "$dir/x86_64-unknown-linux-musl/release/novalit"
STUB
chmod +x "$FIXTURE_BIN/docker"
export LOG="$FIXTURE_BASE/runs"
PATH="$FIXTURE_BIN:$PATH" bash release.sh build > "$FIXTURE_BASE/out"
assert_eq 2 "$(grep -c 'run --rm' "$LOG")" "two container builds"
assert_contains "$LOG" "--user $(id -u):$(id -g)"
assert_contains "$LOG" "rust:1.100.1-alpine@sha256:"
state=dist-release/0.1.0-beta.1/.build.json
assert_contains "$state" '"muslContainer": "rust:1.100.1-alpine@sha256:'
assert_contains "$state" 'novalit-v0.1.0-beta.1-x86_64-unknown-linux-musl'
assert_contains "$state" 'novalit-v0.1.0-beta.1-x86_64-unknown-linux-gnu'
