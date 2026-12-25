#!/usr/bin/env bash
# Run from the repository root with a clean ui/dist. No optional checks.
set -euo pipefail

step() {
  local name=$1
  shift
  echo "+ $name"
  "$@" || { echo "FAILED: $name" >&2; exit 1; }
}
ui() (cd ui && PATH="$PWD/node_modules/.bin:$PATH" "$@")
clean_dist() {
  local changes
  changes=$(git status --porcelain --untracked-files=all -- ui/dist) || return 1
  if [[ -n "$changes" ]]; then echo "$changes"; return 1; fi
}

step 'committed ui/dist is clean' clean_dist
step 'npm ci' ui npm ci --ignore-scripts
step 'npm outdated (must be empty)' ui npm outdated
step 'npm audit' ui npm audit
step 'npm audit signatures' ui npm audit signatures
step 'svelte-check' ui svelte-check --tsconfig ./tsconfig.json --fail-on-warnings
step 'tsc' ui tsc --noEmit -p tsconfig.json --runExternalCode
step 'production build' ui npm run build
# Every rebuilt file, compressed variants included, equals the committed one.
step 'committed ui/dist rebuild-diff' clean_dist
step 'production, CSP, PWA and compression' node ci/check-dist.mjs ui/dist
step 'shell, manifest and worker revalidation' node ci/check-headers.mjs
step 'shell size' node ci/ui-policy.mjs size
step 'MCP discovery renewal' node ci/ui-policy.mjs discovery
step 'Rust build' cargo build --locked --workspace
step 'agent skill matches the built binary' node --test skills/deliver/tests/*.test.mjs
step 'gate, notices and eval pins' node --test ci/check-dist.test.mjs ci/check-headers.test.mjs ci/community.test.mjs ci/ui-*.test.mjs evals/tests/{grading,oracles}.test.mjs
step 'Rust tests including revalidation and both MCP transports' cargo test --locked --workspace
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  step 'Chromium' ui playwright install --with-deps chromium
fi
step 'unit, browser and production tests' ui npm test
step 'real-server contract' ui npm run test:server
step 'axe and overflow' ui npm run shoot
