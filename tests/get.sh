#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home" DELIVER_RELEASE_BASE="file://$tmp/releases"
mkdir -p "$HOME" "$tmp/releases"
unset DELIVER_VERSION
bin="$HOME/.local/bin/deliver"
case $(uname -m) in arm64|aarch64) arch=aarch64 ;; *) arch=x86_64 ;; esac
case $(uname) in
  Darwin) target=$arch-apple-darwin ;;
  Linux) target=$arch-unknown-linux-musl ;;
esac
name=deliver-v1.2.3-beta.1-$target
cd "$tmp/releases"
printf 'right file\n' > "$name"
printf 'other\n' > "deliver-v1.2.3-beta.1-$arch-unknown-linux-gnu"
if command -v sha256sum >/dev/null; then sha256sum deliver-*; else shasum -a 256 deliver-*; fi > sums
cp sums SHA256SUMS.txt
cd - >/dev/null
sed '$d' get.sh | bash
[[ ! -e "$bin" ]]
bash get.sh
[[ -x "$bin" && $(cat "$bin") == 'right file' ]]
printf 'old\n' > "$bin"
if bash get.sh </dev/null >"$tmp/out" 2>&1; then exit 1; fi
grep -i 'stop.*server.*back up.*database' "$tmp/out"
[[ $(cat "$bin") == old ]]
bash get.sh --yes
[[ $(cat "$bin.bak") == old ]]
reject() {
  if bash get.sh --yes >"$tmp/out" 2>&1; then exit 1; fi
  grep -i "$1" "$tmp/out"
  [[ $(cat "$bin") == 'right file' && $(cat "$bin.bak") == old ]]
}
export DELIVER_VERSION=v1.2.3-beta.1
printf 'cut' > "$tmp/releases/$name"
reject checksum
mv "$tmp/releases/$name" "$tmp/releases/missing"
reject download
sed "s/$arch/other/g" "$tmp/releases/sums" > "$tmp/releases/SHA256SUMS.txt"
reject 'no .*file'
DELIVER_RELEASE_BASE=http://example.invalid reject https
echo 'PASS local install, checksums, missing assets, truncation and replacement'

# Serve a tiny copy of the release pages through a local curl stub.
unset DELIVER_VERSION DELIVER_RELEASE_BASE
export site="$tmp/site"
mkdir -p "$site/download" "$tmp/bin"
cat > "$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
url=${!#}
while [[ "$1" != -o ]]; do shift; done
cp "$site/${url#https://github.com/zlnew/deliver/releases}" "$2"
STUB
chmod +x "$tmp/bin/curl"
export PATH="$tmp/bin:$PATH"
for tag in v3.0.0-beta.1 v2.0.0 v1.0.0; do
  echo "<a href=\"/zlnew/deliver/releases/tag/$tag\">" >> "$site/?page=1"
  mkdir "$site/download/$tag"
  (
    cd "$site/download/$tag"
    file="deliver-$tag-$target"
    if [[ "$tag" == v2.0.0 ]]; then file="deliver-$tag-other"; fi
    echo "$tag" > "$file"
    if command -v sha256sum >/dev/null; then sha256sum "$file"; else shasum -a 256 "$file"; fi > SHA256SUMS.txt
  )
done
bash get.sh --yes
[[ $(cat "$bin") == v1.0.0 ]]
DELIVER_VERSION=3.0.0-beta.1 bash get.sh --yes
[[ $(cat "$bin") == v3.0.0-beta.1 ]]
sed -n '1p' "$site/?page=1" > "$tmp/preview"
mv "$tmp/preview" "$site/?page=1"
bash get.sh --yes
[[ $(cat "$bin") == v3.0.0-beta.1 ]]
echo 'PASS release selection, pinned tag and preview fallback'
