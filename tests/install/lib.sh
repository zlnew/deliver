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
  EXTRA=() ALLOWED=""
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

# Every path and content of the test outside the home, except the log of the
# fakes and the path in ALLOWED (from the test folder, such as "./other place").
outside_home() {
  (cd "$CASE" && { find .; find . -type f -exec cksum {} +; } | awk -v allowed="./home|./calls|$ALLOWED" '
    BEGIN {n = split(allowed, skip, "|")}
    {path = substr($0, index($0, "./"))
     for (i = 1; i <= n; i++) if (path == skip[i] || index(path, skip[i] "/") == 1) next
     print}' | LC_ALL=C sort)
}

# Runs install.sh in the throwaway home. Sets OUT (both streams) and RC, and
# fails if anything outside the home changed. Add variables with EXTRA=(NAME=value).
install_sh() {
  local before
  before=$(outside_home)
  set +e
  OUT=$(cd "$CASE" && env -i PATH="$FAKES:$PATH" HOME="$H" CALLS="$CALLS" TERM=dumb \
    ${EXTRA[@]+"${EXTRA[@]}"} bash "$ROOT/install.sh" "$@" 2>&1 </dev/null)
  RC=$?
  set -e
  [[ "$(outside_home)" == "$before" ]] || fail "something outside the home changed: $(diff <(echo "$before") <(outside_home))"
}
from_archive() { install_sh --archive "$DIST/$NAME" "$@"; }

nothing_written() { [[ -z "$(ls -A "$H")" ]] || fail "something was written: $(ls -A "$H")"; }

# Serves the release folder on a free port from 7560 to 7569 until the test
# ends. Sets WEB_PORT. Every request adds a line to the file WEB_LOG.
web_server() {
  command -v node >/dev/null || skip "node is not installed"
  local base; base="$WORK/web-$(basename "$CASE")"
  WEB_LOG="$base.log"; : >"$WEB_LOG"
  node -e '
    const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
    const [dir, log, ready] = process.argv.slice(1);
    const listen = port => {
      const server = http.createServer((request, response) => {
        fs.appendFileSync(log, request.url + "\n");
        fs.readFile(path.join(dir, path.basename(request.url)), (error, bytes) => { response.statusCode = error ? 404 : 200; response.end(bytes); });
      });
      server.on("error", () => { if (port < 7569) listen(port + 1); else process.exit(1); });
      server.listen(port, "127.0.0.1", () => { fs.writeFileSync(ready + ".new", String(port)); fs.renameSync(ready + ".new", ready); });
    };
    listen(7560);' "$DIST" "$WEB_LOG" "$base.port" >/dev/null 2>&1 &
  WEB_PID=$!
  trap 'kill "$WEB_PID" 2>/dev/null' EXIT
  local try
  for try in {1..100}; do [[ ! -f "$base.port" ]] || break; sleep 0.1; done
  WEB_PORT=$(cat "$base.port") || fail "the test server did not start"
}
# Fails if the server saw a request. Then proves that it would have noticed one.
no_requests() {
  [[ ! -s "$WEB_LOG" ]] || fail "it sent a request: $(cat "$WEB_LOG")"
  curl --noproxy '*' -fsS -o /dev/null "http://127.0.0.1:$WEB_PORT/SHA256SUMS.txt"
  [[ "$(cat "$WEB_LOG")" == /SHA256SUMS.txt ]] || fail "the test server does not record requests"
}

# The summary or plan as "<status> <what>" lines, with the same words for both.
steps() {
  printf '%s\n' "$OUT" | awk '/^(Summary|Plan)/ {on=1; next} on && /^$/ {exit} on {print substr($0, 3, 33)}' |
    sed -e 's/^installed/install  /' -e 's/^linked/link  /' -e 's/^created /create  /' -e 's/^replaced/replace /' -e 's/ *$//'
}

# The JSON object that follows the first line with this text.
json_after() { printf '%s\n' "$OUT" | awk -v head="$1" 'index($0, head) {on=1} on && /^\{/ {in_json=1} in_json {print} in_json && /^\}/ {exit}'; }
