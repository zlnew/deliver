#!/usr/bin/env bash
# Runs every install.sh test. Each test gets a throwaway home and a copy of the
# files that install.sh needs, both under the user's cache folder. The real
# home, the real tools and the real service are never used.
#
#   bash tests/install/run.sh            all tests
#   bash tests/install/run.sh checksum   only tests with "checksum" in the name
#   KEEP_INSTALL_TEST=1 bash ...         keep the throwaway folders
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd "$here/../.." && pwd -P)
WORK="$HOME/.cache/deliver-install-test/run-$$"
export REPO WORK

if [[ ! -f "$REPO/install.sh" ]]; then
  echo "FAIL: install.sh is missing at the repository root" >&2
  exit 1
fi
mkdir -p "$WORK"
cleanup() {
  if [[ "${KEEP_INSTALL_TEST:-0}" == 1 ]]; then echo "kept $WORK"; else rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

# shellcheck source=lib.sh
. "$here/lib.sh"
for file in "$here"/test_*.sh; do
  # shellcheck disable=SC1090
  . "$file"
done

# Not inside an "if": that would turn off "set -e" in the test.
run_one() {
  (set -e; new_case "$1"; "$1") >"$WORK/$1.log" 2>&1
  echo $? >"$WORK/$1.code"
}

names=$(compgen -A function | grep '^t_' | grep -F -- "${1:-t_}")
running=0
for name in $names; do
  run_one "$name" &
  running=$((running + 1))
  if ((running % 8 == 0)); then wait; fi
done
wait

passed=0 failed=0 skipped=0
for name in $names; do
  code=$(cat "$WORK/$name.code" 2>/dev/null || echo none)
  case "$code" in
    0) passed=$((passed + 1)); echo "ok      ${name#t_}" ;;
    77) skipped=$((skipped + 1)); echo "skipped ${name#t_}: $(tail -n 1 "$WORK/$name.log")" ;;
    *) failed=$((failed + 1)); echo "FAILED  ${name#t_} (exit $code)"; sed 's/^/        /' "$WORK/$name.log" ;;
  esac
done
echo "$passed passed, $failed failed, $skipped skipped"
((failed == 0 && passed > 0))
