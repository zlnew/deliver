# Where the binary comes from, and that only verified bytes are installed.

t_archive_is_verified_and_installed() {
  from_archive --targets global
  code 0
  cmp "$DIST/$NAME" "$H/.local/bin/deliver"
  [[ "$(mode "$H/.local/bin/deliver")" == -rwxr-xr-x ]] || fail "wrong mode"
  has "$H/.local/bin/deliver"
}
t_checksums_can_be_in_another_file() {
  mv "$DIST/SHA256SUMS.txt" "$CASE/sums"
  from_archive --targets global
  code 1; has "SHA256SUMS.txt"; missing "$H/.local/bin/deliver"
  from_archive --targets global --checksums "$CASE/sums"
  code 0
}
t_checksum_mismatch_stops_everything() {
  echo "echo changed" >>"$DIST/$NAME"
  from_archive --all
  code 1; has "does not match"
  [[ -z "$(ls -A "$H")" ]] || fail "something was written: $(ls -A "$H")"
  [[ ! -s "$CALLS" ]] || fail "the tampered file was run"
}
t_checksum_mismatch_stops_dry_run() {
  echo "echo changed" >>"$DIST/$NAME"
  from_archive --all --dry-run
  code 1; has "does not match"
}
t_checksum_line_must_name_the_file_once() {
  printf '%s  other\n' "$(hash_of "$DIST/$NAME")" >"$DIST/SHA256SUMS.txt"
  from_archive; code 1; has "has no"
  printf '%s  %s\n' "$(hash_of "$DIST/$NAME")" "$NAME" "$(printf '0%.0s' {1..64})" "$NAME" >"$DIST/SHA256SUMS.txt"
  from_archive; code 1
  printf 'abc  %s\n' "$NAME" >"$DIST/SHA256SUMS.txt"
  from_archive; code 1
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_archive_for_another_machine_is_refused() {
  release "deliver-v$VERSION-aarch64-apple-darwin" one
  install_sh --archive "$DIST/deliver-v$VERSION-aarch64-apple-darwin"
  code 1; has "x86_64-unknown-linux-musl"
  release renamed one
  install_sh --archive "$DIST/renamed"; code 1
}
t_archive_built_by_release_sh_for_this_linux_is_accepted() {
  release "deliver-v$VERSION-x86_64-unknown-linux-gnu" one
  install_sh --archive "$DIST/deliver-v$VERSION-x86_64-unknown-linux-gnu" --targets global
  code 0
}
t_archive_name_must_have_the_release_shape() {
  local name cpu=x86_64-unknown-linux-musl
  for name in "deliver-v..-$cpu" "deliver-v-$cpu" "deliver-$cpu" "deliver-v0.1-$cpu" "deliver-v0.1.0.1-$cpu" "deliver-v0..0-$cpu" \
    "deliver-v01.1.0-$cpu" "deliver-v0.1.0-beta-$cpu" "deliver-v0.1.0-beta..1-$cpu" "deliver-v0.1.0-beta.1-extra-$cpu" "deliver-v0.1.0-alpha.1-$cpu" \
    "deliver-v0.1.0-$cpu-extra" "deliver-v0.1.0-$cpu.gz" "x-deliver-v0.1.0-$cpu" "deliver-v0.1.0-x86_64-unknown-linux-uclibc"; do
    release "$name" one
    install_sh --archive "$DIST/$name" --targets global
    code 1; has "is not a release file"; [[ -z "$(ls -A "$H")" ]] || fail "$name was accepted"
  done
  for name in "deliver-v0.1.0-$cpu" "deliver-v0.1.0-beta.1-$cpu" "deliver-v10.20.30-rc.40-$cpu"; do
    release "$name" one; install_sh --archive "$DIST/$name" --targets global; code 0
  done
}
t_archive_missing() { install_sh --archive "$DIST/nothing"; code 1; has "nothing"; }
t_archive_that_does_not_run_is_not_installed() {
  printf '#!/bin/sh\nexit 1\n' >"$DIST/$NAME"
  printf '%s  %s\n' "$(hash_of "$DIST/$NAME")" "$NAME" >"$DIST/SHA256SUMS.txt"
  from_archive; code 1; has "does not run"; missing "$H/.local/bin/deliver"
}

t_download_from_a_local_folder() {
  EXTRA=(DELIVER_RELEASE_BASE="file://$DIST")
  install_sh --targets global
  code 0; cmp "$DIST/$NAME" "$H/.local/bin/deliver"
  install_sh --targets global
  code 0; has "unchanged"
}
t_download_picks_the_file_of_the_machine() {
  local row
  EXTRA=(DELIVER_RELEASE_BASE="file://$DIST")
  for row in "Linux x86_64 x86_64-unknown-linux-musl" "Linux aarch64 aarch64-unknown-linux-musl" \
    "Darwin arm64 aarch64-apple-darwin" "Darwin x86_64 x86_64-apple-darwin"; do
    set -- $row
    machine "$1" "$2"
    release "deliver-v$VERSION-$3" "$3"
    install_sh --targets global --prefix "$H/$3"
    code 0; cmp "$DIST/deliver-v$VERSION-$3" "$H/$3/bin/deliver"
  done
}
t_download_with_wrong_checksum_stops() {
  EXTRA=(DELIVER_RELEASE_BASE="file://$DIST")
  echo changed >>"$DIST/$NAME"
  install_sh
  code 1; has "does not match"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_download_missing_names_the_other_ways() {
  EXTRA=(DELIVER_RELEASE_BASE="file://$CASE/none")
  install_sh
  code 1; has "--archive"; has "--from-source"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
# folder_with <name>...: a release folder with these files and their checksums.
folder_with() {
  local name
  rm -f "$DIST"/*
  for name in "$@"; do
    fake_deliver "$DIST/$name" "$name"
    printf '%s  %s\n' "$(hash_of "$DIST/$name")" "$name" >>"$DIST/SHA256SUMS.txt"
  done
  [[ $# != 0 ]] || printf '%s  other\n' "$(printf '0%.0s' {1..64})" >"$DIST/SHA256SUMS.txt"
  EXTRA=(DELIVER_RELEASE_BASE="file://$DIST")
}
t_download_with_musl_only() {
  folder_with "$NAME"; install_sh --targets global
  code 0; cmp "$DIST/$NAME" "$H/.local/bin/deliver"; has "Using $NAME"
}
t_download_with_gnu_only() {
  local gnu="deliver-v$VERSION-x86_64-unknown-linux-gnu"
  folder_with "$gnu"; install_sh --targets global
  code 0; cmp "$DIST/$gnu" "$H/.local/bin/deliver"
  [[ "$(printf '%s\n' "$OUT" | grep -c "^Using $gnu")" == 1 ]] || fail "it does not say which file"
  printf '%s\n' "$OUT" | grep "^Using $gnu" | grep -q glibc || fail "it does not mention glibc"
}
t_download_with_both_takes_musl() {
  folder_with "deliver-v$VERSION-x86_64-unknown-linux-gnu" "$NAME"; install_sh --targets global
  code 0; cmp "$DIST/$NAME" "$H/.local/bin/deliver"; hasnt "glibc"
}
t_download_with_neither_stops() {
  folder_with; install_sh
  code 1; has "$NAME"; has "x86_64-unknown-linux-gnu"; has "--from-source"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
  folder_with "deliver-v$VERSION-aarch64-unknown-linux-gnu"; install_sh; code 1; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_download_gnu_with_a_wrong_hash_stops() {
  local gnu="deliver-v$VERSION-x86_64-unknown-linux-gnu"
  folder_with "$gnu"; echo changed >>"$DIST/$gnu"; install_sh
  code 1; has "does not match"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_download_ignores_a_checksum_listed_twice() {
  local gnu="deliver-v$VERSION-x86_64-unknown-linux-gnu"
  folder_with "$gnu"; cat "$DIST/SHA256SUMS.txt" >"$CASE/line"; cat "$CASE/line" >>"$DIST/SHA256SUMS.txt"; install_sh
  code 1; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_download_has_no_gnu_file_on_macos() {
  machine Darwin x86_64; folder_with "deliver-v$VERSION-x86_64-unknown-linux-gnu"; install_sh
  code 1; hasnt "linux-gnu"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_download_needs_https() {
  EXTRA=(DELIVER_RELEASE_BASE="http://127.0.0.1:7599/x")
  install_sh; code 1; has "https://"
}
t_default_names_match_the_release_code() {
  command -v node >/dev/null || skip "node is not installed"
  local target
  for target in x86_64-unknown-linux-musl aarch64-unknown-linux-musl aarch64-apple-darwin x86_64-apple-darwin; do
    [[ "$(cd "$REPO" && node --input-type=module -e "import {binaryName} from './ci/package.mjs'; console.log(binaryName(process.argv[1], process.argv[2]))" "v$VERSION" "$target")" == "deliver-v$VERSION-$target" ]] || fail "$target"
  done
}

fake_cargo() {
  fake_deliver "$CASE/built" source
  printf '#!/bin/sh\necho "cargo $* in $PWD" >>"$CALLS"\nmkdir -p "$CARGO_TARGET_DIR/release"\ncp "%s" "$CARGO_TARGET_DIR/release/deliver"\n' "$CASE/built" >"$FAKES/cargo"
  chmod 755 "$FAKES/cargo"
}
t_from_source_runs_the_locked_build() {
  fake_cargo; ALLOWED="./checkout/target"
  install_sh --from-source --targets global
  code 0; cmp "$CASE/built" "$H/.local/bin/deliver"
  grep -qx "cargo build --release --locked -p deliver-cli in $ROOT" "$CALLS" || fail "wrong build command: $(cat "$CALLS")"
}
t_from_source_dry_run_builds_nothing() {
  fake_cargo
  install_sh --from-source --all --dry-run
  code 0; missing "$ROOT/target"; [[ ! -s "$CALLS" ]] || fail "called: $(cat "$CALLS")"
}
t_missing_tools_are_named() {
  # A PATH with only the basic tools, without cargo, curl or a hash tool.
  local tool only="$CASE/only"
  mkdir "$only"
  for tool in bash awk cat cp cut dirname basename chmod cmp date diff env find grep head ls mkdir mktemp mv od readlink rm sed tr; do
    ln -s "$(command -v "$tool")" "$only/$tool"
  done
  cp "$FAKES/uname" "$only/"
  EXTRA=(PATH="$only")
  install_sh --from-source; code 1; has "cargo"
  install_sh; code 1; has "sha256sum"
  ln -s "$(command -v sha256sum || command -v shasum)" "$only/"
  install_sh; code 1; has "curl"
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}

t_different_binary_is_kept_without_force() {
  from_archive --targets global; code 0
  release "$NAME" two
  from_archive --targets global
  code 3; has "--force"
  grep -q "build: one" "$H/.local/bin/deliver" || fail "it was replaced"
  from_archive --targets global --force
  code 0
  grep -q "build: two" "$H/.local/bin/deliver" || fail "it was not replaced"
  grep -q "build: one" "$H"/.deliver-backup/*/bin/deliver || fail "no backup"
}
t_binary_path_that_is_a_folder_stops() {
  mkdir -p "$H/.local/bin/deliver"
  from_archive --force; code 1; has "folder"
}
t_prefix_must_not_be_the_root_folder() {
  local prefix
  for prefix in / // /. ; do
    from_archive --prefix "$prefix"; code 1; has "root folder"
    from_archive --prefix "$prefix" --dry-run; code 1; has "root folder"
  done
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_default_place_that_leads_outside_the_home_stops() {
  mkdir "$CASE/outside" "$H/.local"; ln -s "$CASE/outside" "$H/.local/bin"
  from_archive --targets global; code 1; has "--prefix"; missing "$H/$SKILL"
  # Chosen by the user, so allowed.
  ALLOWED="./outside"; from_archive --targets global --prefix "$H/.local"; code 0
}
t_prefix_changes_the_place() {
  ALLOWED="./other place"
  from_archive --targets global,codex --prefix "$CASE/other place"
  code 0; [[ -x "$CASE/other place/bin/deliver" ]] || fail "not there"; missing "$H/.local/bin"
  has "command = \"$CASE/other place/bin/deliver\""
}
