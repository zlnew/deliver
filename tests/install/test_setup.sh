# Database, service, dry run, and what the script refuses.

DB=.local/share/novalit/novalit.db

t_database_is_created_once() {
  from_archive --targets global; code 0
  [[ -f "$H/$DB" ]] || fail "no database"
  echo "my data" >"$H/$DB"
  from_archive --targets global; code 0
  [[ "$(cat "$H/$DB")" == "my data" ]] || fail "the database was replaced"
  [[ "$(grep -c ' init ' "$CALLS")" == 1 ]] || fail "init ran again: $(cat "$CALLS")"
  hasnt "back it up"
  # Another binary can change the database for good, so then it warns.
  release "$NAME" two
  from_archive --targets global --force; code 0; has "back it up"
  [[ "$(cat "$H/$DB")" == "my data" ]] || fail "the database was replaced"
}
t_database_never_goes_to_a_server() {
  EXTRA=(NOVALIT_SERVER=https://example.invalid NOVALIT_TOKEN=secret-value)
  from_archive --targets global; code 0
  grep -q "init server=none" "$CALLS" || fail "init saw the server: $(cat "$CALLS")"
  has "NOVALIT_SERVER"; hasnt "secret-value"
}
t_database_path_from_the_environment() {
  EXTRA=(NOVALIT_DB="$H/data/my.db"); from_archive --targets global; code 0
  [[ -f "$H/data/my.db" ]] || fail "not there"; missing "$H/$DB"
}
t_database_outside_the_home_is_skipped() {
  EXTRA=(NOVALIT_DB="$CASE/outside.db"); from_archive --targets global; code 3; missing "$CASE/outside.db"
  EXTRA=(XDG_DATA_HOME="$CASE/data"); from_archive --targets global; code 3; missing "$CASE/data"
  EXTRA=(NOVALIT_DB="$H/none/../../outside.db"); from_archive --targets global; code 1; missing "$CASE/outside.db"
}

UNIT=.config/systemd/user/novalit.service
t_no_service_without_the_flag() {
  from_archive --targets global; code 0; missing "$H/.config"
}
t_service_files() {
  from_archive --targets global --service; code 0
  grep -qx "ExecStart=\"$H/.local/bin/novalit\" serve --bind 127.0.0.1:7420" "$H/$UNIT" || fail "$(cat "$H/$UNIT")"
  grep -qx "EnvironmentFile=$H/.config/novalit/env" "$H/$UNIT" || fail "$(cat "$H/$UNIT")"
  grep -qx "Environment=\"NOVALIT_DB=$H/$DB\"" "$H/$UNIT" || fail "$(cat "$H/$UNIT")"
  [[ "$(mode "$H/.config/novalit/env")" == -rw------- ]] || fail "wrong mode"
  grep -qE '^NOVALIT_TOKEN=[0-9a-f]{64}$' "$H/.config/novalit/env" || fail "no token"
  hasnt "$(cut -d = -f 2 "$H/.config/novalit/env")"
  has "systemctl --user"
  ! grep systemctl "$CALLS" || fail "the service manager was called"
  unit_is_clean
}
# systemd-analyze only warns about a line that it ignores, so look at the text.
unit_is_clean() {
  command -v systemd-analyze >/dev/null || return 0
  local said; said=$(systemd-analyze --user verify "$H/$UNIT" 2>&1) || fail "bad unit: $said"
  [[ "$said" != *novalit.service* ]] || fail "systemd complains: $said"
}
t_service_with_spaces_in_the_home() {
  H="$H/a folder with spaces"; mkdir "$H"
  from_archive --targets global --service; code 0
  # systemd does not remove quotes here. With quotes it ignores the file, and
  # the server runs without its token.
  grep -qx "EnvironmentFile=$H/.config/novalit/env" "$H/$UNIT" || fail "$(cat "$H/$UNIT")"
  grep -qx "ExecStart=\"$H/.local/bin/novalit\" serve --bind 127.0.0.1:7420" "$H/$UNIT" || fail "$(cat "$H/$UNIT")"
  unit_is_clean
}
t_service_port() {
  from_archive --targets global --service --port 7555; code 0; grep -q "127.0.0.1:7555$" "$H/$UNIT"
  from_archive --service --port 80x; code 1
  from_archive --service --port 0; code 1
  from_archive --service --port 70000; code 1
}
t_service_token_is_not_shown_by_bash_x() {
  OUT=$(cd "$CASE" && env -i PATH="$FAKES:$PATH" HOME="$H" CALLS="$CALLS" bash -x "$ROOT/install.sh" --archive "$DIST/$NAME" --service 2>&1); RC=$?
  code 0; hasnt "$(cut -d = -f 2 "$H/.config/novalit/env")"
}
t_service_keeps_an_existing_token_file() {
  mkdir -p "$H/.config/novalit"; printf 'NOVALIT_TOKEN=old-value\nOTHER=1\n' >"$H/.config/novalit/env"; chmod 644 "$H/.config/novalit/env"
  from_archive --targets global --service; code 0
  [[ "$(cat "$H/.config/novalit/env")" == "$(printf 'NOVALIT_TOKEN=old-value\nOTHER=1')" ]] || fail "it was changed"
  [[ "$(mode "$H/.config/novalit/env")" == -rw------- ]] || fail "it is readable by others"
  hasnt "old-value"
}
t_service_keeps_a_different_unit_without_force() {
  mkdir -p "$H/.config/systemd/user"; echo mine >"$H/$UNIT"
  from_archive --targets global --service; code 3; [[ "$(cat "$H/$UNIT")" == mine ]] || fail "it was changed"
  from_archive --targets global --service --force; code 0
  grep -q ExecStart "$H/$UNIT"; [[ "$(cat "$H"/.novalit-backup/*/service/novalit.service)" == mine ]] || fail "no backup"
}
t_service_needs_linux() {
  machine Darwin arm64; release "novalit-v$VERSION-aarch64-apple-darwin" one
  install_sh --archive "$DIST/novalit-v$VERSION-aarch64-apple-darwin" --service
  code 1; has "Linux"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}

t_dry_run_writes_nothing() {
  mkdir -p "$H/.claude/skills/novalit"; echo mine >"$H/.claude/skills/novalit/SKILL.md"
  snapshot "$CASE" >"$WORK/before"
  from_archive --all --service --force --dry-run
  code 0; snapshot "$CASE" >"$WORK/after"; diff "$WORK/before" "$WORK/after"
  local place
  for place in .local/bin/novalit $DB $SKILL .claude/skills/novalit .codex/skills/novalit .pi/agent/skills/novalit \
    .config/opencode/skills/novalit .gemini/config/skills/novalit $UNIT .config/novalit/env; do has "$H/$place"; done
  has "[mcp_servers.novalit]"; has "novalit doctor"
}
same_steps() { # <options>: the plan must list what the real run then does
  from_archive "$@" --dry-run; code 0; local plan; plan=$(steps)
  [[ -n "$plan" ]] || fail "no plan"
  from_archive "$@"
  [[ "$(steps)" == "$plan" ]] || fail "the plan was different: $(diff <(echo "$plan") <(steps))"
}
t_dry_run_plan_is_what_the_real_run_does() {
  mkdir -p "$H/.local/bin" "$H/.claude/skills/novalit"; echo other >"$H/.local/bin/novalit"
  same_steps --all --service; has "skipped    database"
  same_steps --all --service --force
  same_steps --all --service --force
  rm -rf "$H"; mkdir "$H"; same_steps --all --copy --service
}
t_dry_run_does_not_promise_a_database() {
  # The new binary is not here yet, so nobody knows if the old one is different.
  mkdir -p "$H/.local/bin"; echo other >"$H/.local/bin/novalit"
  EXTRA=(NOVALIT_RELEASE_BASE="file://$DIST")
  install_sh --targets global --dry-run; code 0; hasnt "create     database"; has "check      database"
  install_sh --targets global; code 3; has "skipped    database"
  install_sh --targets global --dry-run --force; code 0; has "create     database"
  install_sh --targets global --force; code 0; has "created    database"
}
t_a_full_install_changes_only_the_home_and_the_prefix() {
  local before; ALLOWED="./place"; before=$(outside_home)
  from_archive --all --service --prefix "$CASE/place"; code 0
  [[ "$(outside_home)" == "$before" ]] || fail "something else changed"
  [[ "$(cd "$CASE/place" && find . -type f)" == ./bin/novalit ]] || fail "more than the binary is in the prefix"
}
t_dry_run_without_a_source_does_not_download() {
  EXTRA=(NOVALIT_RELEASE_BASE="https://127.0.0.1:7599/none")
  install_sh --dry-run --all; code 0; has "https://127.0.0.1:7599/none/$NAME"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_unsupported_machine_stops() {
  machine MINGW64_NT x86_64; from_archive; code 1; has "Linux and macOS"
  machine Linux riscv64; from_archive; code 1; has "riscv64"
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_bad_options_stop() {
  install_sh --wat; code 1; has "--wat"
  install_sh --archive; code 1
  install_sh --archive x --from-source; code 1
  install_sh --checksums x; code 1
  install_sh --port 7555; code 1
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_home_must_be_usable() {
  EXTRA=(HOME=); from_archive; code 1; has "HOME"
  EXTRA=(HOME=relative); from_archive; code 1
  EXTRA=(HOME=/); from_archive; code 1
  mkdir "$CASE/ho\$me"; EXTRA=(HOME="$CASE/ho\$me"); from_archive; code 1
}
t_help_works() { install_sh --help; code 0; has "--dry-run"; has "--targets"; has "target/"; }
t_nothing_temporary_is_left() {
  from_archive --all --service; code 0
  [[ -z "$(find "$H" -name '*install*')" ]] || fail "left: $(find "$H" -name '*install*')"
}
t_script_rules() {
  bash -n "$REPO/install.sh"
  if grep -nE '(^|[^a-z])(eval|sudo) |/tmp|\| *(ba)?sh( |$)' "$REPO/install.sh"; then fail "forbidden text"; fi
  if command -v shellcheck >/dev/null; then shellcheck "$REPO/install.sh"; fi
}
t_a_skipped_binary_is_not_run() {
  mkdir -p "$H/.local/bin"
  printf '#!/bin/sh\necho "stranger $*" >>"$CALLS"\n' >"$H/.local/bin/novalit"; chmod 755 "$H/.local/bin/novalit"
  from_archive --targets global; code 3; missing "$H/$DB"
  ! grep stranger "$CALLS" || fail "it ran a file that it did not install"
}
t_dry_run_compares_with_an_archive() {
  from_archive --targets global; code 0
  from_archive --targets global --dry-run; code 0; has "unchanged  binary"
  release "$NAME" two
  from_archive --targets global --dry-run; code 0; has "skipped    binary"
  from_archive --targets global --dry-run --force; code 0; has "replace    binary"
  EXTRA=(NOVALIT_RELEASE_BASE="file://$DIST"); install_sh --dry-run; code 0; has "check      binary"
}
t_other_tool_folders_are_mentioned() {
  EXTRA=(CODEX_HOME="$H/elsewhere"); from_archive --targets codex; code 0; has "CODEX_HOME is set"
  EXTRA=(CODEX_HOME="$H/.codex" CLAUDE_CONFIG_DIR="$H/x"); from_archive --targets codex; code 0; hasnt "is set, but"
}
