#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
source "$here/lib.sh"

version=0.1.0-beta.1
tag="v$version"

configure_github_origin() {
  local work=$1 origin=$2
  git -C "$work" remote set-url origin "https://github.com/zlnew/deliver.git"
  git -C "$work" config url."$origin".insteadOf "https://github.com/zlnew/deliver.git"
}

make_fixture ignored-ui fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
printf '{"token":"ignored-secret"}\n' > ui/dist/token.json
assert_eq "" "$(git status --porcelain --untracked-files=all)" "ignored ui/dist file should be ignored by git status"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh check) >"$FIXTURE_BASE/ignored-check.out" 2>&1; then
  fail "check accepted an ignored ui/dist file"
fi
assert_contains "$FIXTURE_BASE/ignored-check.out" "ui/dist/token.json"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/ignored-build.out" 2>&1; then
  fail "build accepted an ignored ui/dist file"
fi
assert_contains "$FIXTURE_BASE/ignored-build.out" "ui/dist/token.json"
rm -f ui/dist/token.json
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/ignored-clean-build.out" 2>&1; then
  cat "$FIXTURE_BASE/ignored-clean-build.out" >&2
  fail "clean build failed after removing the ignored file"
fi
printf '{"token":"ignored-secret"}\n' > ui/dist/token.json
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/ignored-tag.out" 2>&1; then
  fail "tag accepted an ignored ui/dist file"
fi
assert_contains "$FIXTURE_BASE/ignored-tag.out" "ui/dist/token.json"
echo "PASS check, build and tag refuse ignored ui/dist files"

make_fixture ignored-exclude fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
mkdir -p .cargo
printf '[build]\nrustflags = ["--cfg", "hidden"]\n' > .cargo/config.toml
printf 'fn main() {}\n' > crates/deliver-cli/build.rs
printf '.cargo/\ncrates/deliver-cli/build.rs\n' >> .git/info/exclude
assert_eq "" "$(git status --porcelain --untracked-files=all)" "info/exclude files should be hidden from git status"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/exclude-build.out" 2>&1; then
  fail "build accepted files hidden with .git/info/exclude"
fi
assert_contains "$FIXTURE_BASE/exclude-build.out" ".cargo/config.toml"
assert_contains "$FIXTURE_BASE/exclude-build.out" "crates/deliver-cli/build.rs"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh check) >"$FIXTURE_BASE/exclude-check.out" 2>&1; then
  fail "check accepted files hidden with .git/info/exclude"
fi
assert_contains "$FIXTURE_BASE/exclude-check.out" ".cargo/config.toml"
assert_contains "$FIXTURE_BASE/exclude-check.out" "crates/deliver-cli/build.rs"
echo "PASS check and build refuse files hidden by .git/info/exclude"

make_fixture clean-extra fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" env -u RELEASE_SETTINGS RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh check) >"$FIXTURE_BASE/clean-extra-check.out" 2>&1; then
  cat "$FIXTURE_BASE/clean-extra-check.out" >&2
  fail "clean check failed with ignored output exclusions"
fi
if ! (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh build) >"$FIXTURE_BASE/clean-extra-build.out" 2>&1; then
  cat "$FIXTURE_BASE/clean-extra-build.out" >&2
  fail "clean build failed with ignored output exclusions"
fi
echo "PASS clean tree still passes check and build"

make_fixture tag-two-urls fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/twourl-build.out" 2>&1; then
  cat "$FIXTURE_BASE/twourl-build.out" >&2
  fail "two-url fixture build failed"
fi
git init -q --bare "$FIXTURE_BASE/origin2.git"
git remote set-url --add origin "$FIXTURE_BASE/origin2.git"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/twourl-tag.out" 2>&1; then
  fail "tag accepted two remote.origin.url entries"
fi
assert_contains "$FIXTURE_BASE/twourl-tag.out" "exactly one remote.origin.url"
if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag was created with two origin fetch URLs"
fi
if git -C "$FIXTURE_ORIGIN" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  fail "tag reached origin with two origin fetch URLs"
fi
echo "PASS tag refuses two remote.origin.url entries"

make_fixture publish-two-urls fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/pubtwourl-build.out" 2>&1; then
  cat "$FIXTURE_BASE/pubtwourl-build.out" >&2
  fail "publish two-url fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/pubtwourl-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/pubtwourl-tag.out" >&2
  fail "publish two-url fixture tag failed"
fi
git config --add remote.origin.url "https://github.com/other/thing.git"
: > "$FIXTURE_BASE/pubtwourl-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/pubtwourl-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/pubtwourl-publish.out" 2>&1; then
  fail "publish accepted two remote.origin.url entries"
fi
assert_contains "$FIXTURE_BASE/pubtwourl-publish.out" "exactly one remote.origin.url"
[[ ! -s "$FIXTURE_BASE/pubtwourl-gh.log" ]] || fail "gh was called with two origin fetch URLs"
echo "PASS publish refuses two remote.origin.url entries"

make_fixture prepare-origin-tag fast
install_check_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
git tag -a v0.1.0-beta.2 -m "origin only tag" HEAD
git push -q origin "refs/tags/v0.1.0-beta.2"
git tag -d v0.1.0-beta.2 >/dev/null
if git rev-parse --verify --quiet "refs/tags/v0.1.0-beta.2" >/dev/null; then
  fail "origin-only prepare fixture still has the local tag"
fi
if PATH="$FIXTURE_BIN:$PATH" RELEASE_SETTINGS="$FIXTURE_SETTINGS" bash release.sh prepare 0.1.0-beta.2 >"$FIXTURE_BASE/prepare-origin-tag.out" 2>&1; then
  fail "prepare accepted a version whose tag exists on origin only"
fi
assert_contains "$FIXTURE_BASE/prepare-origin-tag.out" "already exists on origin"
assert_eq "main" "$(git branch --show-current)" "origin-only tag refusal left a new branch"
assert_eq "" "$(git status --porcelain)" "origin-only tag refusal changed the tree"
echo "PASS prepare refuses a version whose tag exists only on origin"

make_fixture publish-built-only fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
configure_github_origin "$FIXTURE_WORK" "$FIXTURE_ORIGIN"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/built-build.out" 2>&1; then
  cat "$FIXTURE_BASE/built-build.out" >&2
  fail "built-only fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/built-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/built-tag.out" >&2
  fail "built-only fixture tag failed"
fi
state="dist-release/$version/.build.json"
cp "$state" "$FIXTURE_BASE/built-state.bak"
node -e '
const fs = require("node:fs");
const path = process.argv[1];
const state = JSON.parse(fs.readFileSync(path, "utf8"));
state.built = ["x86_64-unknown-linux-musl"];
fs.writeFileSync(path, JSON.stringify(state, null, 2) + "\n");
' "$state"
: > "$FIXTURE_BASE/built-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/built-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/publish-built.out" 2>&1; then
  fail "publish accepted a .build.json built list edited alone"
fi
assert_contains "$FIXTURE_BASE/publish-built.out" "built targets do not match files"
[[ ! -s "$FIXTURE_BASE/built-gh.log" ]] || fail "gh was called with an edited built list"
echo "PASS publish refuses an edit to .build.json built alone"

token_user="user"
token_pass="secret-token"
token_at="@"
token_host="github.com"
make_fixture redact-pushurl fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
token_url="https://${token_user}:${token_pass}${token_at}${token_host}/zlnew/deliver.git"
git remote set-url origin "$token_url"
git config remote.origin.pushurl "$FIXTURE_ORIGIN"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/redact-pushurl.out" 2>&1; then
  fail "tag accepted a different push URL with a token-bearing fetch URL"
fi
assert_contains "$FIXTURE_BASE/redact-pushurl.out" "https://github.com/zlnew/deliver.git"
assert_not_contains "$FIXTURE_BASE/redact-pushurl.out" "secret-token"
assert_not_contains "$FIXTURE_BASE/redact-pushurl.out" "user:"
echo "PASS push URL mismatch error redacts credentials"

make_fixture redact-origin fast
install_build_stubs "$FIXTURE_BIN"
cd "$FIXTURE_WORK"
bad_url="https://${token_user}:${token_pass}${token_at}${token_host}/zlnew/.."
git remote set-url origin "$bad_url"
git config url."$FIXTURE_ORIGIN".insteadOf "$bad_url"
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh build >"$FIXTURE_BASE/redact-build.out" 2>&1; then
  cat "$FIXTURE_BASE/redact-build.out" >&2
  fail "redact origin fixture build failed"
fi
if ! PATH="$FIXTURE_BIN:$PATH" bash release.sh tag "$version" --confirm --settings "$FIXTURE_SETTINGS" >"$FIXTURE_BASE/redact-tag.out" 2>&1; then
  cat "$FIXTURE_BASE/redact-tag.out" >&2
  fail "redact origin fixture tag failed"
fi
: > "$FIXTURE_BASE/redact-origin-gh.log"
if (cd "$FIXTURE_WORK" && PATH="$FIXTURE_BIN:$PATH" GH_LOG="$FIXTURE_BASE/redact-origin-gh.log" bash release.sh publish "$version" --confirm --settings "$FIXTURE_SETTINGS") >"$FIXTURE_BASE/redact-origin.out" 2>&1; then
  fail "publish accepted .. as repository name"
fi
assert_contains "$FIXTURE_BASE/redact-origin.out" "https://github.com/zlnew/.."
assert_not_contains "$FIXTURE_BASE/redact-origin.out" "secret-token"
assert_not_contains "$FIXTURE_BASE/redact-origin.out" "user:"
[[ ! -s "$FIXTURE_BASE/redact-origin-gh.log" ]] || fail "gh was called for an invalid repository path"
echo "PASS origin URL error redacts credentials and rejects dot-dot"
