#!/usr/bin/env bash
# curl -fsSL https://raw.githubusercontent.com/zlnew/novalit/main/get.sh | bash
# Pick a tag with NOVALIT_VERSION. To replace an install, use bash -s -- --yes.
main() (
  set -euo pipefail
  die() { echo "NovaLit: $*" >&2; exit 1; }
  [[ $# == 0 || ( $# == 1 && $1 == --yes ) ]] || die "Usage: bash get.sh [--yes]"
  case $(uname -m) in
    x86_64|amd64) cpu=x86_64 ;;
    arm64|aarch64) cpu=aarch64 ;;
    *) die "No release file for $(uname -m)." ;;
  esac
  case $(uname -s) in
    Linux) targets=("$cpu-unknown-linux-musl" "$cpu-unknown-linux-gnu") ;;
    Darwin) targets=("$cpu-apple-darwin") ;;
    *) die "No release file for $(uname -s)." ;;
  esac
  bin="${HOME:?}/.local/bin"
  [[ "$HOME" == /* && ! -L "$HOME/.local" && ! -L "$bin" ]] || die "Use a local bin folder inside your home."
  mkdir -p "$bin"
  tmp=$(mktemp -d "$bin/.novalit.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT

  fetch() {
    case "$1" in
      file://*) cp "${1#file://}" "$2" ;;
      https://*) curl -qfsSL --proto '=https' -o "$2" "$1" ;;
      *) die "Use https:// or file:// for NOVALIT_RELEASE_BASE." ;;
    esac
  }

  version='v[0-9]+[.][0-9]+[.][0-9]+(-(beta|rc)[.][0-9]+)?'
  tag=${NOVALIT_VERSION:-}
  if [[ -n "$tag" ]]; then
    tag=v${tag#v}
    [[ "$tag" =~ ^$version$ ]] || die "Invalid release version."
  fi

  # The release page lists tags in publication order. Keep the newest
  # compatible preview in case there is no compatible stable release.
  releases=https://github.com/zlnew/novalit/releases
  choose() {
    local target
    fetch "$1/SHA256SUMS.txt" "$tmp/sums" || return 1
    for target in "${targets[@]}"; do
      name=$(awk -v target="-$target" -v tag="$2" -v version="$version" '
        $2 ~ ("^novalit-" version target "$") && (!tag || $2 == "novalit-" tag target) {
          print $2; exit
        }' "$tmp/sums")
      if [[ -n "$name" ]]; then
        base=$1
        return 0
      fi
    done
    return 1
  }

  find_release() {
    if [[ -n ${NOVALIT_RELEASE_BASE:-} || -n "$tag" ]]; then
      choose "${NOVALIT_RELEASE_BASE:-$releases/download/$tag}" "$tag"
      return
    fi
    local page=1 preview=""
    while true; do
      fetch "$releases?page=$page" "$tmp/page" || die "Cannot download the GitHub release page."
      grep -Eo "/zlnew/novalit/releases/tag/$version\"" "$tmp/page" | awk '!seen[$0]++' > "$tmp/tags" || true
      while read -r link; do
        tag=${link##*/}
        tag=${tag%\"}
        if [[ "$tag" == *-* && -n "$preview" ]]; then continue; fi
        if choose "$releases/download/$tag" "$tag"; then
          [[ "$tag" == *-* ]] || return 0
          preview=$tag
        fi
      done < "$tmp/tags"
      grep -q 'rel="next"' "$tmp/page" || break
      page=$((page+1))
    done
    [[ -n "$preview" ]] && choose "$releases/download/$preview" "$preview"
  }
  find_release || die "No release file found for $(uname -s) $cpu."
  want=$(awk -v name="$name" '$NF == name {print}' "$tmp/sums")
  [[ ${want:0:64} =~ ^[0-9a-f]{64}$ && "$want" == "${want:0:64}  $name" ]] ||
    die "Invalid checksum for $name."
  fetch "$base/$name" "$tmp/novalit" || die "Could not download $name."
  if command -v sha256sum >/dev/null; then
    sum=$(sha256sum < "$tmp/novalit")
  else
    sum=$(shasum -a 256 < "$tmp/novalit")
  fi
  [[ ${sum%% *} == "${want:0:64}" ]] || die "Wrong checksum for $name. Nothing installed."
  chmod 755 "$tmp/novalit"

  [[ ! -L "$bin/novalit" && ! -L "$bin/novalit.bak" ]] || die "Cannot replace a symbolic link."
  if [[ -e "$bin/novalit" ]]; then
    echo 'Stop the server and back up the database before replacing NovaLit.' >&2
    if [[ ${1:-} != --yes ]]; then
      [[ -t 2 ]] || die 'Run again with --yes to replace NovaLit.'
      read -r -p 'Replace NovaLit? [y/N] ' answer </dev/tty || die 'Run again with --yes to replace NovaLit.'
      [[ "$answer" == y || "$answer" == yes ]] || die 'Nothing installed.'
    fi
    [[ -f "$bin/novalit" && ! -d "$bin/novalit.bak" ]] || die "Cannot back up NovaLit."
    cp -p "$bin/novalit" "$tmp/backup"
    mv -f "$tmp/backup" "$bin/novalit.bak"
  fi
  mv -f "$tmp/novalit" "$bin/novalit"
  echo "Installed $name in $bin/novalit."
  echo 'Run: export PATH="$HOME/.local/bin:$PATH"'
  echo 'Then try https://github.com/zlnew/novalit/blob/main/docs/first-try.md'
)
main "$@"
