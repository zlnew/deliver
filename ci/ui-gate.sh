#!/usr/bin/env bash
# Run from the repository root after rebuilding ui/dist. No optional checks.
set -euo pipefail

step() {
  local name=$1
  shift
  echo "+ $name"
  "$@" || { echo "FAILED: $name" >&2; exit 1; }
}
next() (cd ui-next && PATH="$PWD/node_modules/.bin:$PATH" "$@")
clean_dist() {
  local changes
  changes=$(git status --porcelain --untracked-files=all -- ui/dist) || return 1
  if [[ -n "$changes" ]]; then echo "$changes"; return 1; fi
}
same_build() {
  # Both trees are independently checked against their complete file inventories.
  # Equal manifests imply byte equality, including every compressed variant.
  local before
  before=$(sha256sum ui-next/dist/manifest.json) || return 1
  next npm run build && node ci/check-dist.mjs ui-next/dist && sha256sum --check <<< "$before"
}

step 'committed ui/dist rebuild-diff' clean_dist
step 'legacy distribution' node ci/check-dist.mjs
step 'npm ci' next npm ci --ignore-scripts
step 'npm outdated (must be empty)' next npm outdated
step 'npm audit' next npm audit
step 'npm audit signatures' next npm audit signatures
step 'svelte-check' next svelte-check --tsconfig ./tsconfig.json --fail-on-warnings
step 'tsc' next tsc --noEmit -p tsconfig.json --runExternalCode
step 'production build' next npm run build
step 'production, CSP, PWA and compression' node ci/check-dist.mjs ui-next/dist
step 'shell, manifest and worker revalidation' node ci/check-headers.mjs
step 'generated ui-next/dist rebuild-diff' same_build
step 'shell size' node ci/ui-policy.mjs size
step 'MCP discovery renewal' node ci/ui-policy.mjs discovery
step 'Rust build' cargo build --locked --workspace
step 'gate, notices and eval pins' node --test ci/check-dist.test.mjs ci/check-headers.test.mjs ci/community.test.mjs ci/ui-*.test.mjs evals/tests/{grading,oracles}.test.mjs
step 'Rust tests including revalidation and both MCP transports' cargo test --locked --workspace
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  step 'Chromium' next playwright install --with-deps chromium
fi
step 'unit, browser and production tests' next npm test
step 'real-server contract' next npm run test:server
step 'axe and overflow' next npm run shoot
