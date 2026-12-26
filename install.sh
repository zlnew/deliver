#!/usr/bin/env bash
# Installs NovaLit for one person on Linux or macOS: the binary, the database,
# the agent skill, and optionally a systemd user unit. It prints the MCP
# settings for each tool and never writes them. Run it from a checkout of the
# repository: ./install.sh --help
#
# macOS ships bash 3.2, so this file avoids newer features.
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
SKILL_SOURCE="$ROOT/skills/novalit"
ALL_TARGETS="global claude codex pi opencode antigravity"

usage() {
  cat <<'HELP'
Usage: ./install.sh [options]

Where the binary comes from (default: download the release of this checkout)
  --archive <file>     use a release file from disk
  --checksums <file>   its SHA256SUMS.txt (default: the one next to the file)
  --from-source        build it with cargo. This writes to target/ in this checkout

What to install
  --targets <list>     where to put the skill, separated by commas:
                       global,claude,codex,pi,opencode,antigravity
                       (default: global and every tool that has a config folder)
  --all                every target
  --copy               copy the skill into each tool instead of linking it
  --service            also write a systemd user unit and a token file (Linux)
  --port <number>      port for the unit (default: 7420)
  --prefix <folder>    put the binary in <folder>/bin (default: ~/.local)

How
  --dry-run            print the plan and write nothing
  --force              replace what is different, after moving it to a backup
  --help               show this text

NOVALIT_RELEASE_BASE is the address of the folder with the release files. It
starts with https:// or file://.

Exit codes: 0 done, 1 stopped, 3 done but something of yours was left as it is.
HELP
}

die() {
  echo "install.sh: $1" >&2
  shift
  if (($#)); then printf '  %s\n' "$@" >&2; fi
  exit 1
}

# ---- Options ----------------------------------------------------------------

ARCHIVE="" CHECKSUMS="" FROM_SOURCE=0 TARGETS="" ALL=0 COPY=0 FORCE=0 SERVICE=0 DRY=0 PORT="" PREFIX="" TARGETS_SET=0
while (($#)); do
  case "$1" in
    --archive | --checksums | --targets | --port | --prefix)
      [[ -n "${2:-}" ]] || die "$1 needs a value" "See ./install.sh --help"
      case "$1" in
        --archive) ARCHIVE=$2 ;;
        --checksums) CHECKSUMS=$2 ;;
        --targets) TARGETS=$2 TARGETS_SET=1 ;;
        --port) PORT=$2 ;;
        --prefix) PREFIX=$2 ;;
      esac
      shift 2
      ;;
    --from-source) FROM_SOURCE=1; shift ;;
    --all) ALL=1; shift ;;
    --copy) COPY=1; shift ;;
    --service) SERVICE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --force) FORCE=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option: $1" "See ./install.sh --help" ;;
  esac
done
[[ -z "$ARCHIVE" || "$FROM_SOURCE" == 0 ]] || die "use either --archive or --from-source"
[[ -z "$CHECKSUMS" || -n "$ARCHIVE" ]] || die "--checksums needs --archive"
[[ "$TARGETS_SET" == 0 || "$ALL" == 0 ]] || die "use either --targets or --all"
[[ -z "$PORT" || "$SERVICE" == 1 ]] || die "--port needs --service"
PORT=${PORT:-7420}
[[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] && ((PORT <= 65535)) || die "--port must be a number from 1 to 65535"

# ---- This machine -----------------------------------------------------------

OS=$(uname -s)
CPU=$(uname -m)
case "$OS" in
  Linux | Darwin) ;;
  *) die "this script supports Linux and macOS, not $OS" ;;
esac
case "$CPU" in
  x86_64 | amd64) CPU=x86_64 ;;
  aarch64 | arm64) CPU=aarch64 ;;
  *) die "there is no NovaLit binary for this CPU: $CPU" "Supported: x86_64 and aarch64 (arm64)" ;;
esac
if [[ "$OS" == Linux ]]; then TARGET="$CPU-unknown-linux-musl"; else TARGET="$CPU-apple-darwin"; fi
[[ "$SERVICE" == 0 || "$OS" == Linux ]] || die "--service needs systemd, so it works on Linux only" "On macOS start the server yourself: novalit serve"

# ---- Paths ------------------------------------------------------------------

# These paths end up in JSON, TOML, a unit file and a shell command. Refuse the
# few characters that would need a different escape in each of them.
check_path() { # <what> <path>
  case "$2" in
    *[[:cntrl:]]* | *[\"\'\\\$\`%]*) die "$1 has a character that this script does not support: $2" ;;
    */../* | */..) die "$1 must not contain '..': $2" ;;
  esac
}
absolute() { if [[ "$1" == /* ]]; then printf '%s' "$1"; else printf '%s' "$PWD/${1#./}"; fi; }

[[ "${HOME:-}" == /* && -d "${HOME:-}" ]] || die "HOME is not set to an existing folder"
HOME=${HOME%/}
[[ -n "$HOME" ]] || die "HOME must not be the root folder"
check_path "HOME" "$HOME"
HOME_REAL=$(cd -P -- "$HOME" && pwd -P)

PREFIX_CHOSEN=$PREFIX
PREFIX=$(absolute "${PREFIX:-$HOME/.local}")
[[ ! "$PREFIX" -ef / ]] || die "--prefix must not be the root folder"
PREFIX=${PREFIX%/}
check_path "--prefix" "$PREFIX"
BIN="$PREFIX/bin/novalit"
GLOBAL="$HOME/.agents/skills/novalit"
BACKUPS="$HOME/.novalit-backup"
TOKEN_FILE="$HOME/.config/novalit/env"
UNIT="$HOME/.config/systemd/user/novalit.service"

# The same rule as in the CLI: NOVALIT_DB, then XDG_DATA_HOME, then the home folder.
DB=$(absolute "${NOVALIT_DB:-${XDG_DATA_HOME:-$HOME/.local/share}/novalit/novalit.db}")
check_path "the database path (NOVALIT_DB or XDG_DATA_HOME)" "$DB"

# True if a folder is, or would be created, inside the home folder. Links are followed.
inside_home() {
  local path=$1 real
  while [[ ! -e "$path" && ! -L "$path" ]]; do path=$(dirname -- "$path"); done
  [[ -d "$path" ]] || return 1
  real=$(cd -P -- "$path" 2>/dev/null && pwd -P) || return 1
  case "$real/" in "$HOME_REAL"/*) return 0 ;; esac
  return 1
}

# The places that a person did not choose must be in the home folder.
[[ -n "$PREFIX_CHOSEN" ]] || inside_home "$PREFIX/bin" ||
  die "$PREFIX/bin leads outside your home folder, or to a missing folder" "If you want that, choose it yourself: --prefix <folder>"
((!FORCE)) || inside_home "$BACKUPS" ||
  die "$BACKUPS is where --force keeps the old files, but it leads outside your home folder or is not a folder" "Move it away and run this script again."

skill_place() {
  case "$1" in
    global) echo "$GLOBAL" ;;
    claude) echo "$HOME/.claude/skills/novalit" ;;
    codex) echo "$HOME/.codex/skills/novalit" ;;
    pi) echo "$HOME/.pi/agent/skills/novalit" ;;
    opencode) echo "$HOME/.config/opencode/skills/novalit" ;;
    antigravity) echo "$HOME/.gemini/config/skills/novalit" ;;
  esac
}
tool_exists() {
  case "$1" in
    global) true ;;
    claude) [[ -d "$HOME/.claude" ]] ;;
    codex) [[ -d "$HOME/.codex" ]] ;;
    pi) [[ -d "$HOME/.pi/agent" ]] ;;
    opencode) [[ -d "$HOME/.config/opencode" ]] ;;
    # ~/.gemini alone can also belong to the Gemini CLI.
    antigravity) [[ -d "$HOME/.gemini/config" || -d "$HOME/.gemini/antigravity-cli" ]] ;;
  esac
}

# CHOSEN is a list with a space around each name, in a fixed order.
CHOSEN=" "
chosen() { [[ "$CHOSEN" == *" $1 "* ]]; }
if ((TARGETS_SET)); then
  rest="$TARGETS,"
  while [[ -n "$rest" ]]; do
    name=${rest%%,*} rest=${rest#*,}
    case " $ALL_TARGETS " in
      *" $name "*) [[ -n "$name" ]] || die "--targets has an empty name" ;;
      *) die "unknown target: $name" "Known targets: ${ALL_TARGETS// /, }" ;;
    esac
    chosen "$name" || CHOSEN="$CHOSEN$name "
  done
else
  for name in $ALL_TARGETS; do
    if ((ALL)) || tool_exists "$name"; then CHOSEN="$CHOSEN$name "; fi
  done
fi
# A link needs something to point to.
if ((!COPY)) && ! chosen global; then CHOSEN=" global$CHOSEN"; fi

# ---- Report -----------------------------------------------------------------

SUMMARY="" NOTES="" LEFT=0
line() { SUMMARY="$SUMMARY$(printf '  %-10s %-22s %s' "$1" "$2" "$3")"$'\n'; }
note() { NOTES="$NOTES  - $1"$'\n'; }
# did <install|link|replace|create> <what> <detail>
did() {
  if ((DRY)); then line "$1" "$2" "$3"; return; fi
  case "$1" in install | link) line "${1}ed" "$2" "$3" ;; *) line "${1}d" "$2" "$3" ;; esac
}
left() { LEFT=1; line "skipped" "$1" "$2"; }

# ---- Changes ----------------------------------------------------------------

STAGE="" PART=""
cleanup() {
  if [[ -n "$PART" ]]; then rm -f -- "$PART"; fi
  if [[ -n "$STAGE" ]]; then rm -rf -- "$STAGE"; fi
}
trap cleanup EXIT

exists() { [[ -e "$1" || -L "$1" ]]; }

# Moves something old out of the way. Backups are not kept next to the
# original: a tool would load a second skill from there.
BACKUP=""
back_up() { # <path> <group>
  if ((DRY)); then BACKED_UP="$BACKUPS/<date>/$2/$(basename -- "$1")"; return; fi
  if [[ -z "$BACKUP" ]]; then
    local base n=1
    base="$BACKUPS/$(date +%Y%m%d-%H%M%S)"
    mkdir -p -- "$BACKUPS"
    BACKUP=$base
    until mkdir -- "$BACKUP" 2>/dev/null; do
      ((n < 100)) || die "cannot create a backup folder in $BACKUPS"
      n=$((n + 1)) BACKUP="$base-$n"
    done
  fi
  BACKED_UP="$BACKUP/$2/$(basename -- "$1")"
  mkdir -p -- "$BACKUP/$2"
  mv -- "$1" "$BACKED_UP"
}

# ---- 1. Binary --------------------------------------------------------------

hash_of() {
  local out
  if command -v sha256sum >/dev/null; then out=$(sha256sum <"$1"); else out=$(shasum -a 256 <"$1"); fi
  printf '%s' "${out%% *}"
}
# Every line that is about this file, also one in a wrong form.
lines_about() { # <name> <checksum file>
  awk -v name="$1" '{last = $NF; sub(/\r$/, "", last); sub(/^\*/, "", last); sub(/^\.\//, "", last)} last == name' "$2"
}
# Prints the checksum. Fails unless there is exactly one line about this file and it is valid.
checksum_of() { # <name> <checksum file>
  local lines
  lines=$(lines_about "$1" "$2")
  [[ "${lines:0:64}" =~ ^[0-9a-f]{64}$ && "$lines" == "${lines:0:64}  $1" ]] && printf '%s' "${lines:0:64}"
}
verify() { # <file> <name in the checksum file> <checksum file>
  local want
  want=$(checksum_of "$2" "$3") || die "$3 does not have exactly one valid checksum for $2"
  [[ "$(hash_of "$1")" == "$want" ]] || die "$2 does not match its checksum in SHA256SUMS.txt" "Do not use this file. Nothing was installed."
}
version_here() { awk -F'"' '/^\[/ {here = ($0 == "[workspace.package]")} here && /^version *=/ {print $2; exit}' "$ROOT/Cargo.toml"; }

# The names that ci/package.mjs gives to release files.
# release.sh uses the gnu name on Linux without musl tools.
RELEASE_VERSION='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?'
TARGET_NAMES=$TARGET
if [[ "$OS" == Linux ]]; then TARGET_NAMES="($TARGET|$CPU-unknown-linux-gnu)"; fi

check_binary_source() {
  if ((FROM_SOURCE)); then
    command -v cargo >/dev/null || die "--from-source needs cargo, which was not found" "Install Rust from https://rustup.rs, or use --archive"
    FROM="built from this checkout"
    return
  fi
  command -v sha256sum >/dev/null || command -v shasum >/dev/null || die "cannot check the download: neither sha256sum nor shasum was found"
  if [[ -n "$ARCHIVE" ]]; then
    [[ "$ARCHIVE" != *[[:cntrl:]]* ]] || die "the path of the archive has a line break or another control character, so this is not a release file"
    [[ -f "$ARCHIVE" ]] || die "there is no such file: $ARCHIVE"
    # Not with basename in $(...): that drops a line break at the end.
    NAME=${ARCHIVE##*/}
    [[ "$NAME" =~ ^novalit-v$RELEASE_VERSION-$TARGET_NAMES$ ]] ||
      die "$NAME is not a release file for this machine" "Expected a name such as novalit-v$(version_here)-$TARGET"
    CHECKSUMS=${CHECKSUMS:-$(dirname -- "$ARCHIVE")/SHA256SUMS.txt}
    [[ -f "$CHECKSUMS" ]] || die "there is no checksum file: $CHECKSUMS" "Give its path with --checksums <file>"
    verify "$ARCHIVE" "$NAME" "$CHECKSUMS"
    FROM="from $ARCHIVE, checksum ok"
    return
  fi
  command -v curl >/dev/null || die "the download needs curl, which was not found" "Use --archive or --from-source"
  local version
  version=$(version_here)
  [[ -n "$version" ]] || die "cannot read the version from $ROOT/Cargo.toml"
  NAME="novalit-v$version-$TARGET"
  BASE=${NOVALIT_RELEASE_BASE:-https://github.com/zlnew/novalit/releases/download/v$version}
  BASE=${BASE%/}
  case "$BASE" in https://* | file://*) ;; *) die "NOVALIT_RELEASE_BASE must start with https:// or file://" ;; esac
  FROM="from $BASE/$NAME, checked against SHA256SUMS.txt"
  if [[ "$OS" == Linux ]]; then
    GNU_NAME="novalit-v$version-$CPU-unknown-linux-gnu"
    if ((DRY)); then FROM="$FROM, or $GNU_NAME if only that one is listed there"; fi
  fi
}

OTHER_WAYS=("Use a file you have: ./install.sh --archive <file> --checksums <SHA256SUMS.txt>"
  "Or build it here:    ./install.sh --from-source")
# Picks the release file that the checksum file lists. The musl file is static
# and needs no glibc, so it goes first.
GNU_NAME=""
choose_download() { # <checksum file>
  if [[ -n "$(lines_about "$NAME" "$1")" ]]; then
    echo "Using $NAME: it is the release file for this machine."
  elif [[ -n "$GNU_NAME" && -n "$(lines_about "$GNU_NAME" "$1")" ]]; then
    echo "Using $GNU_NAME: the release has no musl file. This one needs a Linux with glibc."
    NAME=$GNU_NAME
    FROM="from $BASE/$NAME, checked against SHA256SUMS.txt"
  else
    die "$BASE/SHA256SUMS.txt does not list $NAME${GNU_NAME:+ or $GNU_NAME}" "${OTHER_WAYS[@]}"
  fi
  # A file that is listed in a wrong way is a reason to stop, not to take another one.
  checksum_of "$NAME" "$1" >/dev/null ||
    die "$BASE/SHA256SUMS.txt does not have exactly one valid checksum for $NAME" "The release is damaged. Nothing was installed."
}

fetch() { # <name> <file>
  curl --fail --location --silent --show-error --connect-timeout 20 --proto '=https,file' --proto-redir '=https' \
    --output "$2" -- "$BASE/$1" || die "cannot download $BASE/$1" \
    "There may be no published file for this version and machine." "${OTHER_WAYS[@]}"
}

# Leaves the checked binary in the staging folder.
get_binary() {
  STAGE=$(mktemp -d "$HOME/.novalit-install.XXXXXX")
  if ((FROM_SOURCE)); then
    echo "Building NovaLit. This takes a few minutes."
    local out="$ROOT/target"
    (cd -- "$ROOT" && unset CARGO_BUILD_TARGET && CARGO_TARGET_DIR="$out" cargo build --release --locked -p novalit-cli) || die "the build failed"
    cp -- "$out/release/novalit" "$STAGE/novalit"
  elif [[ -n "$ARCHIVE" ]]; then
    # Check the copy, because that is what gets installed.
    cp -- "$ARCHIVE" "$STAGE/novalit"
    verify "$STAGE/novalit" "$NAME" "$CHECKSUMS"
  else
    echo "Downloading from $BASE"
    fetch SHA256SUMS.txt "$STAGE/SHA256SUMS.txt"
    choose_download "$STAGE/SHA256SUMS.txt"
    fetch "$NAME" "$STAGE/novalit"
    verify "$STAGE/novalit" "$NAME" "$STAGE/SHA256SUMS.txt"
  fi
  chmod 755 "$STAGE/novalit"
  VERSION=$("$STAGE/novalit" --version 2>/dev/null) || die "the binary does not run on this machine" "Try --from-source"
}

BIN_READY=0 BIN_SAME=0 BIN_UNKNOWN=0
install_binary() {
  [[ ! -d "$BIN" ]] || die "$BIN is a folder"
  local parent="$PREFIX/bin" how=install detail="$BIN" new=""
  while [[ ! -e "$parent" ]]; do parent=$(dirname -- "$parent"); done
  [[ -d "$parent" && -w "$parent" ]] || die "you cannot write to $parent" "Choose another folder with --prefix <folder>"
  if ((!DRY)); then
    get_binary
    new="$STAGE/novalit"
  elif [[ -n "$ARCHIVE" ]]; then
    new=$ARCHIVE VERSION="not run yet"
  elif exists "$BIN"; then
    # The new file is not here yet, so a dry run cannot compare.
    if ((FORCE)); then
      BIN_READY=1
      line "check" "binary" "$BIN exists. If the new one is different, the old one is backed up and replaced. New one: $FROM"
    else
      BIN_UNKNOWN=1
      line "check" "binary" "$BIN exists. If the new one is different, it is kept, unless you use --force. New one: $FROM"
    fi
    return
  else
    VERSION="not run yet"
  fi
  if [[ -f "$BIN" && -x "$BIN" ]] && cmp -s -- "$new" "$BIN"; then
    BIN_READY=1 BIN_SAME=1
    line "unchanged" "binary" "$BIN ($VERSION)"
    return
  fi
  if exists "$BIN"; then
    if ((!FORCE)); then
      left "binary" "$BIN exists and is a different file. Use --force to back it up and replace it."
      return
    fi
    back_up "$BIN" bin
    how=replace detail="$BIN, old one in $BACKED_UP"
  fi
  if ((!DRY)); then
    mkdir -p -- "$PREFIX/bin"
    # Next to its final place, so that the last step is one rename.
    PART=$(mktemp "$PREFIX/bin/.novalit.XXXXXX")
    cat -- "$new" >"$PART"
    chmod 755 "$PART"
    mv -f -- "$PART" "$BIN"
    PART=""
  fi
  BIN_READY=1
  did "$how" "binary" "$detail ($VERSION, $FROM)"
}

# ---- 2. Database ------------------------------------------------------------

OLD_DB="${XDG_DATA_HOME:-$HOME/.local/share}/deliver/deliver.db"
OLD_ENV="$HOME/.config/deliver/env"
MOVE_DB=0 MOVE_TOKEN=0

plan_move() {
  local path name
  if [[ -z "${NOVALIT_DB:-}" && -f "$OLD_DB" ]] && ! exists "$DB"; then MOVE_DB=1; fi
  if [[ -f "$OLD_ENV" ]] && ! exists "$TOKEN_FILE"; then MOVE_TOKEN=1; fi
  if ((MOVE_DB || MOVE_TOKEN)); then
    if systemctl --user is-active --quiet deliver.service 2>/dev/null; then
      die "Run systemctl --user stop deliver.service before copying. Later writes would be lost."
    fi
    note "Stop all Deliver writers before copying. Later writes will stay in the old database."
  fi
  for path in "$OLD_DB" "$OLD_ENV" "$HOME/.config/systemd/user/deliver.service" "$PREFIX/bin/deliver"; do
    if exists "$path"; then note "Kept Deliver file: $path"; fi
  done
  for name in $ALL_TARGETS; do
    path=$(skill_place "$name")
    path="${path%/novalit}/deliver"
    if exists "$path"; then note "Kept Deliver skill: $path"; fi
  done
}

copy_token() {
  ((MOVE_TOKEN)) || return 0
  inside_home "$(dirname -- "$TOKEN_FILE")" || die "token folder leads outside your home"
  [[ ! -L "$OLD_ENV" ]] && inside_home "$(dirname -- "$OLD_ENV")" || die "check the old token file: $OLD_ENV"
  if ((!DRY)); then
    mkdir -p -- "$(dirname -- "$TOKEN_FILE")"
    PART=$(mktemp "$TOKEN_FILE.XXXXXX")
    sed -n 's/^DELIVER_TOKEN=\(.\{1,\}\)$/NOVALIT_TOKEN=\1/p' "$OLD_ENV" >"$PART"
    [[ -s "$PART" ]] || die "no DELIVER_TOKEN in $OLD_ENV"
    ln "$PART" "$TOKEN_FILE"
    rm -- "$PART"
    PART=""
  fi
  did create "token file" "$TOKEN_FILE (NOVALIT_TOKEN from $OLD_ENV, mode 600)"
}

install_database() {
  if exists "$DB"; then
    line "unchanged" "database" "$DB exists and was not opened"
    if ((!BIN_SAME)); then note "A newer binary changes the database on its first use, and there is no way back. If this is an upgrade, stop the server and back it up first: $ROOT/skills/novalit/references/setup-and-operations.md"; fi
  elif ! inside_home "$(dirname -- "$DB")"; then
    left "database" "$DB is outside your home folder. Create it yourself: novalit init"
  elif ((BIN_UNKNOWN)); then
    line "check" "database" "$DB is created only if the binary above is the same as the new one"
  elif ((!BIN_READY)); then
    left "database" "not created, because the binary was skipped"
  elif ((MOVE_DB)); then
    if ((!DRY)); then
      (unset NOVALIT_SERVER NOVALIT_TOKEN NOVALIT_PROJECT; "$BIN" --db "$DB" init --from "$OLD_DB" >/dev/null) || die "could not copy $OLD_DB"
    fi
    did create "database" "$DB (novalit init --from $OLD_DB)"
  elif ((DRY)); then
    did create "database" "$DB"
  else
    # init works on a file, so a server from the environment must not be seen.
    (unset NOVALIT_SERVER NOVALIT_TOKEN NOVALIT_PROJECT; "$BIN" --db "$DB" init >/dev/null) || die "novalit init failed for $DB" "The binary is installed. Fix the problem and run this script again."
    did create "database" "$DB"
  fi
}

# ---- 3. Skill ---------------------------------------------------------------

same_skill() { [[ -d "$1" ]] && diff -r -- "$SKILL_SOURCE" "$1" >/dev/null 2>&1; }

GLOBAL_READY=0
install_skill() { # <target>
  local place parent what="skill for $1" how=link detail
  place=$(skill_place "$1")
  parent=$(dirname -- "$place")
  if [[ "$1" == global ]]; then what="skill (shared)"; fi
  if [[ "$1" == global ]] || ((COPY)); then how=install; fi
  detail=$place
  if ! inside_home "$parent"; then
    left "$what" "$parent leads outside your home folder, or to a missing folder"
    return
  fi
  if [[ "$1" != global ]]; then
    if chosen global && [[ -d "$parent" && "$parent" -ef "$(dirname -- "$GLOBAL")" ]]; then
      line "unchanged" "$what" "$parent is the shared folder"
      return
    fi
    if ((!COPY && !GLOBAL_READY)); then
      left "$what" "the shared copy is not this version, so there is nothing to link to"
      return
    fi
    if ((!COPY)) && [[ -L "$place" && "$(readlink "$place")" == "$GLOBAL" ]]; then
      line "unchanged" "$what" "$place"
      return
    fi
  fi
  if same_skill "$place"; then
    if [[ "$1" == global ]]; then GLOBAL_READY=1; fi
    line "unchanged" "$what" "$place"
    return
  fi
  if exists "$place"; then
    if ((!FORCE)); then
      left "$what" "$place exists and is different. Use --force to back it up and replace it."
      return
    fi
    back_up "$place" "$1"
    detail="$place, old one in $BACKED_UP" how=replace
  fi
  if [[ "$1" == global ]]; then GLOBAL_READY=1; fi
  if ((!DRY)); then
    mkdir -p -- "$parent"
    if [[ "$1" == global ]] || ((COPY)); then
      mkdir -- "$STAGE/skill"
      cp -R -- "$SKILL_SOURCE/." "$STAGE/skill/"
      mv -- "$STAGE/skill" "$place"
    else
      ln -s -- "$GLOBAL" "$place"
    fi
  fi
  if [[ "$how" == link ]]; then detail="$detail -> $GLOBAL"; fi
  did "$how" "$what" "$detail"
}

# ---- 4. Service -------------------------------------------------------------

# EnvironmentFile takes the rest of the line as the path. It must not have
# quotes: systemd would ignore it, and the server would run without its token.
unit_text() {
  cat <<UNIT_TEXT
[Unit]
Description=NovaLit (local-first delivery gate)

[Service]
EnvironmentFile=$TOKEN_FILE
Environment="NOVALIT_DB=$DB"
ExecStart="$BIN" serve --bind 127.0.0.1:$PORT
Restart=on-failure
RestartSec=3
NoNewPrivileges=true

[Install]
WantedBy=default.target
UNIT_TEXT
}

install_service() {
  local folder how=create detail=$UNIT
  for folder in "$(dirname -- "$TOKEN_FILE")" "$(dirname -- "$UNIT")"; do
    if ! inside_home "$folder"; then left "service" "$folder leads outside your home folder"; return; fi
  done
  if [[ -L "$TOKEN_FILE" ]] || { exists "$TOKEN_FILE" && [[ ! -f "$TOKEN_FILE" ]]; }; then
    left "service" "$TOKEN_FILE is not a normal file"
    return
  fi

  if [[ -f "$TOKEN_FILE" ]]; then
    if [[ "$(ls -ld -- "$TOKEN_FILE" | cut -c 1-10)" == -rw------- ]]; then
      line "unchanged" "token file" "$TOKEN_FILE"
    else
      if ((!DRY)); then chmod 600 "$TOKEN_FILE"; fi
      line "mode 600" "token file" "$TOKEN_FILE, content not changed"
    fi
    if ! grep -q '^NOVALIT_TOKEN=.' "$TOKEN_FILE"; then note "$TOKEN_FILE has no NOVALIT_TOKEN, so every program on this machine can use the server."; fi
  else
    if ((!DRY)); then
      mkdir -p -- "$(dirname -- "$TOKEN_FILE")"
      # The token goes from the system straight into the file, never through a
      # variable: "bash -x" would show it.
      (
        umask 077
        {
          printf 'NOVALIT_TOKEN='
          od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
          printf '\n'
        } >"$STAGE/env"
      )
      mv -- "$STAGE/env" "$TOKEN_FILE"
    fi
    did create "token file" "$TOKEN_FILE (mode 600)"
  fi

  if [[ -f "$UNIT" ]] && unit_text | cmp -s - "$UNIT"; then
    line "unchanged" "service unit" "$UNIT"
    return
  fi
  if exists "$UNIT"; then
    if ((!FORCE)); then
      left "service unit" "$UNIT exists and is different. Use --force to back it up and replace it."
      return
    fi
    back_up "$UNIT" service
    how=replace detail="$UNIT, old one in $BACKED_UP"
  fi
  if ((!DRY)); then
    mkdir -p -- "$(dirname -- "$UNIT")"
    unit_text >"$STAGE/unit"
    chmod 644 "$STAGE/unit"
    mv -- "$STAGE/unit" "$UNIT"
  fi
  did "$how" "service unit" "$detail (127.0.0.1:$PORT, not started)"
}

# ---- 5. What to do next -----------------------------------------------------

print_mcp() {
  local servers
  servers="{
  \"mcpServers\": {
    \"novalit\": {
      \"command\": \"$BIN\",
      \"args\": [\"--project\", \"<slug>\", \"mcp\", \"stdio\"]
    }
  }
}"
  [[ "$CHOSEN" != " global " ]] || return 0
  echo
  echo "MCP settings. Nothing was written: add them yourself, and replace <slug> with your"
  echo "project name. If the file already has the outer keys, add only the \"novalit\" part."
  if chosen claude; then
    printf "\nClaude Code, run this command:\n\nclaude mcp add --scope user novalit -- %q --project '<slug>' mcp stdio\n" "$BIN"
  fi
  if chosen codex; then
    printf '\nCodex, add to %s:\n\n[mcp_servers.novalit]\ncommand = "%s"\nargs = ["--project", "<slug>", "mcp", "stdio"]\n' "$HOME/.codex/config.toml" "$BIN"
  fi
  if chosen pi; then
    printf '\npi, add to %s:\n\n%s\n' "$HOME/.pi/agent/mcp.json" "$servers"
  fi
  if chosen opencode; then
    printf '\nopencode, add to %s\n(version 2; in version 1 "novalit" goes directly under "mcp"):\n\n' "$HOME/.config/opencode/opencode.jsonc"
    cat <<OPENCODE
{
  "mcp": {
    "servers": {
      "novalit": {
        "type": "local",
        "command": ["$BIN", "--project", "<slug>", "mcp", "stdio"]
      }
    }
  }
}
OPENCODE
  fi
  if chosen antigravity; then
    printf '\nAntigravity, add to %s:\n\n%s\n' "$HOME/.gemini/config/mcp_config.json" "$servers"
  fi
}

# Says so if a tool was told to use another folder than its normal one.
other_folder() { # <target> <variable> <normal folder in the home>
  if chosen "$1" && [[ -n "${!2:-}" && "${!2%/}" != "$HOME/$3" ]]; then
    note "$2 is set, but this script used ~/$3. The tool may not see the skill there."
  fi
}

print_next() {
  local found
  if chosen claude; then note "Claude Code: start a new session. Type /novalit to load the skill yourself."; fi
  if chosen codex; then
    note "Codex: since 0.176.0 it shows the model only the name of a skill, not what it is for. Write \$novalit in your request to be sure that it is used."
    if ((COPY)) && chosen global; then note "Codex also reads ~/.agents/skills, so with --copy it lists the skill twice. Links do not have this effect."; fi
  fi
  if chosen pi; then note "pi: start a new session or run /reload. Type /skill:novalit to load the skill yourself."; fi
  if chosen opencode; then note "opencode: start a new session, and name the NovaLit skill in your request if it is not used."; fi
  if chosen antigravity; then note "Antigravity: start a new conversation or run /skills reload."; fi
  other_folder claude CLAUDE_CONFIG_DIR .claude
  other_folder codex CODEX_HOME .codex
  other_folder pi PI_CODING_AGENT_DIR .pi/agent
  other_folder opencode XDG_CONFIG_HOME .config
  if [[ -n "${NOVALIT_SERVER:-}" ]]; then note "NOVALIT_SERVER is set, so novalit commands go to that server and not to $DB."; fi
  if [[ -n "${NOVALIT_DB:-}" ]]; then note "NOVALIT_DB is set now. A tool that starts without it uses another database."; fi
  found=$(command -v novalit || true)
  if [[ -z "$found" ]]; then
    note "$PREFIX/bin is not in your PATH. Add it in your shell settings: export PATH=\"$PREFIX/bin:\$PATH\""
  elif [[ ! "$found" -ef "$BIN" ]] && ((!DRY)); then
    note "The command novalit runs $found, not $BIN. Change the order in your PATH."
  fi
  if ((SERVICE)); then
    note "The service is not started. Start it with: systemctl --user daemon-reload && systemctl --user enable --now novalit.service"
    note "Clients of the server need the token in $TOKEN_FILE as NOVALIT_TOKEN."
  fi
  if [[ -n "$NOTES" ]]; then printf '\nGood to know\n%s' "$NOTES"; fi
  printf '\nNext command:\n\n%q doctor\n' "$BIN"
}

[[ -f "$SKILL_SOURCE/SKILL.md" ]] || die "skills/novalit is missing next to install.sh" "Run it from a complete checkout of the NovaLit repository"
plan_move
check_binary_source
install_binary
install_database
copy_token
for name in $ALL_TARGETS; do
  if chosen "$name"; then install_skill "$name"; fi
done
if ((SERVICE)); then install_service; fi

if ((DRY)); then printf 'Plan (dry run, nothing was written)\n%s' "$SUMMARY"; else printf '\nSummary\n%s' "$SUMMARY"; fi
print_mcp
print_next
if ((LEFT && !DRY)); then
  printf '\nSomething was skipped, see the summary.\n'
  exit 3
fi
