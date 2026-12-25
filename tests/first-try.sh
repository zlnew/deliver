#!/usr/bin/env bash
# bash tests/first-try.sh [page], default docs/first-try.md.
# Each bash block runs in the same shell. Compare each text block to that step alone.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TMPDIR="$tmp" HOME="$tmp"
unset DELIVER_SERVER DELIVER_JSON DELIVER_TOKEN
awk -v dir="$tmp" '
  /^```bash$/ { step++; mode="command"; print "{"; next }
  /^```text$/ { mode="output"; next }
  /^```$/ {
    if (mode=="command") print "} > \"" dir "/" step ".out\" 2>&1"
    mode=""; next
  }
  mode=="command" { print }
  mode=="output" { print > (dir "/" step ".want") }
  END { if (step < 3 || mode) exit 1; print "steps=" step }
' "${1:-docs/first-try.md}" > "$tmp/run"
trap 'cat "$tmp"/*.out >&2' ERR
source "$tmp/run"
trap - ERR
for ((i=1; i<=steps; i++)); do
  cat "$tmp/$i.out"
  while IFS= read -r line; do
    grep -Fxq -- "$line" "$tmp/$i.out" || { echo "Missing output: $line" >&2; exit 1; }
  done < "$tmp/$i.want"
done
