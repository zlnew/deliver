#!/usr/bin/env bash
# Run every release.sh test in a throwaway clone under the user's home.
set -euo pipefail

# A git hook can export GIT_DIR/GIT_WORK_TREE; never let tests touch the caller's repo.
unset $(git rev-parse --local-env-vars) 2>/dev/null || true

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
REPO_ROOT=$(cd "$here/../.." && pwd -P)
export REPO_ROOT
SCRATCH="$HOME/.cache/novalit-release-test/run-$$"
export SCRATCH
mkdir -p "$SCRATCH/scratch"
export TMPDIR="$SCRATCH/scratch"

# Never let an inherited GH point outside this run's scratch folder.
if [[ -n "${GH:-}" ]]; then
  case "$GH" in
    "$SCRATCH"|"$SCRATCH"/*) ;;
    *)
      echo "release tests: refusing GH outside the test scratch folder: $GH" >&2
      exit 1
      ;;
  esac
fi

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

test_files=()
if (($#)); then
  for name in "$@"; do
    [[ -f "$here/$name" ]] || {
      echo "FAIL: unknown test file: $name" >&2
      exit 1
    }
    test_files+=("$here/$name")
  done
else
  for candidate in "$here"/test_*.sh; do
    [[ -f "$candidate" ]] || continue
    test_files+=("$candidate")
  done
fi

if ((${#test_files[@]} == 0)); then
  echo "FAIL: no release tests found" >&2
  exit 1
fi

for test_file in "${test_files[@]}"; do
  echo "== $(basename "$test_file")"
  bash "$test_file"
done

echo "All ${#test_files[@]} release test files passed."
