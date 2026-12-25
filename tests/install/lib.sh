# Helpers for the install.sh tests. Sourced by run.sh.

fail() { echo "FAIL: $*"; [[ -z "${OUT:-}" ]] || printf '%s\n' "--- output (exit $RC)" "$OUT"; exit 1; }
skip() { echo "$*"; exit 77; }
has() { [[ "$OUT" == *"$1"* ]] || fail "expected in the output: $1"; }
hasnt() { [[ "$OUT" != *"$1"* ]] || fail "not expected in the output: $1"; }
code() { [[ "$RC" == "$1" ]] || fail "expected exit $1, got $RC"; }
is_link_to() { [[ -L "$1" && "$(readlink "$1")" == "$2" ]] || fail "$1 is not a link to $2"; }
is_copy() { [[ -d "$1" && ! -L "$1" ]] && diff -r "$ROOT/skills/deliver" "$1" >/dev/null || fail "$1 is not a real copy of the skill"; }
missing() { [[ ! -e "$1" && ! -L "$1" ]] || fail "$1 should not exist"; }
mode() { ls -ld "$1" | cut -c1-10; }

hash_of() {
  if command -v sha256sum >/dev/null; then sha256sum <"$1"; else shasum -a 256 <"$1"; fi | cut -d ' ' -f 1
}
# Every path below a folder, with type, mode, link target and content hash.
snapshot() {
  (cd "$1" && find . | LC_ALL=C sort | while IFS= read -r path; do
    printf '%s %s' "$(mode "$path")" "$path"
    if [[ -L "$path" ]]; then printf ' -> %s' "$(readlink "$path")"
    elif [[ -f "$path" ]]; then printf ' %s' "$(hash_of "$path")"; fi
    printf '\n'
  done)
}

# A stand-in for the deliver binary. It writes down how it was called.
fake_deliver() {
  cat >"$1" <<'FAKE'
#!/usr/bin/env bash
# build: BUILD
echo "deliver $* server=${DELIVER_SERVER:-none}" >>"$CALLS"
[[ "${1:-}" != --version ]] || { echo "deliver 9.9.9"; exit 0; }
[[ "${1:-}" != --db ]] || { db=$2; shift 2; }
[[ "${1:-}" != init ]] || { mkdir -p "$(dirname "$db")"; echo database >"$db"; echo "Initialized $db"; }
FAKE
  sed "s/BUILD/$2/" "$1" >"$1.tmp" && mv "$1.tmp" "$1"
  chmod 755 "$1"
}

new_case() {
  CASE="$WORK/$1"
  H="$CASE/home" ROOT="$CASE/checkout" FAKES="$CASE/fakes" DIST="$CASE/dist" CALLS="$CASE/calls"
  EXTRA=()
  mkdir -p "$H" "$ROOT" "$FAKES" "$DIST"
  : >"$CALLS"
  cp "$REPO/install.sh" "$REPO/Cargo.toml" "$ROOT/"
  cp -R "$REPO/skills" "$ROOT/skills"
  VERSION=$(awk -F'"' '/^\[workspace.package\]/{p=1} p && /^version/{print $2; exit}' "$ROOT/Cargo.toml")
  SKILL=.agents/skills/deliver
  # None of these may ever be called.
  local name
  for name in sudo systemctl tailscale claude codex pi opencode agy; do
    printf '#!/bin/sh\necho "%s $*" >>"$CALLS"\nexit 1\n' "$name" >"$FAKES/$name"
    chmod 755 "$FAKES/$name"
  done
  machine Linux x86_64
  NAME="deliver-v$VERSION-x86_64-unknown-linux-musl"
  release "$NAME" one
}
machine() {
  printf '#!/bin/sh\ncase "$1" in -s) echo %s;; -m) echo %s;; *) echo %s;; esac\n' "$1" "$2" "$1" >"$FAKES/uname"
  chmod 755 "$FAKES/uname"
}
# release <file name> <build>: a release folder with one file and its checksums.
release() {
  fake_deliver "$DIST/$1" "$2"
  chmod 644 "$DIST/$1"
  printf '%s  %s\n' "$(hash_of "$DIST/$1")" "$1" >"$DIST/SHA256SUMS.txt"
}

# Runs install.sh in the throwaway home. Sets OUT (both streams) and RC.
# Add variables with EXTRA=(NAME=value).
install_sh() {
  set +e
  OUT=$(cd "$CASE" && env -i PATH="$FAKES:$PATH" HOME="$H" CALLS="$CALLS" TERM=dumb \
    ${EXTRA[@]+"${EXTRA[@]}"} bash "$ROOT/install.sh" "$@" 2>&1 </dev/null)
  RC=$?
  set -e
}
from_archive() { install_sh --archive "$DIST/$NAME" "$@"; }

# The JSON object that follows the first line with this text.
json_after() { printf '%s\n' "$OUT" | awk -v head="$1" 'index($0, head) {on=1} on && /^\{/ {in_json=1} in_json {print} in_json && /^\}/ {exit}'; }
