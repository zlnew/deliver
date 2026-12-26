#!/usr/bin/env bash
# Run from the checkout after release.sh build.
set -euo pipefail
version=$(awk -F'"' '/^version = /{print $2; exit}' Cargo.toml)
dir="$PWD/dist-release/$version"
test -f "$dir/novalit-v$version-x86_64-unknown-linux-musl"
grep -q '"muslContainer": "rust:' "$dir/.build.json"
grep -q "\"sha\": \"$(git rev-parse HEAD)\"" "$dir/.build.json"
for image in debian:12-slim ubuntu:22.04; do
  docker run --rm --network none -e HOME=/tmp/home -e NOVALIT_RELEASE_BASE=file:///release \
    -v "$dir:/release:ro" -v "$PWD/get.sh:/get.sh:ro" \
    -v "$PWD/tests/first-try.sh:/test.sh:ro" -v "$PWD/docs:/docs:ro" "$image" \
    bash -euc '
      mkdir "$HOME"
      if command -v cargo || command -v rustc; then exit 1; fi
      bash /get.sh
      cmp_file=/release/novalit-v'"$version"'-x86_64-unknown-linux-musl
      [[ $(sha256sum < "$HOME/.local/bin/novalit") == "$(sha256sum < "$cmp_file")" ]]
      PATH="$HOME/.local/bin:$PATH" bash /test.sh
    '
done
