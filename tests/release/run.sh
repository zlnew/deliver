#!/usr/bin/env bash
# Run every release.sh test in a throwaway clone under the user's home.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO_ROOT=$(cd "$here/../.." && pwd -P)
export REPO_ROOT
SCRATCH="$HOME/.cache/deliver-release-test/run-$$"
export SCRATCH
mkdir -p "$SCRATCH/scratch"
export TMPDIR="$SCRATCH/scratch"

cleanup() {
  if [[ "${KEEP_RELEASE_TEST:-0}" == 1 ]]; then
    echo "kept test scratch at $SCRATCH"
  else
    rm -rf "$SCRATCH"
  fi
}
trap cleanup EXIT

if [[ ! -f "$REPO_ROOT/release.sh" ]]; then
  echo "FAIL: release.sh is missing at the repository root" >&2
  exit 1
fi

total=0
for test_file in "$here"/test_*.sh; do
  [[ -f "$test_file" ]] || continue
  total=$((total + 1))
  echo "== $(basename "$test_file")"
  bash "$test_file"
done

if (( total == 0 )); then
  echo "FAIL: no release tests found" >&2
  exit 1
fi
echo "All $total release test files passed."
