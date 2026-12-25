#!/usr/bin/env bash
# release.sh checks, prepares, builds, tags and publishes a Deliver release
# from the maintainer's machine when GitHub Actions is unavailable.
# Local stack ports, the real origin remote and the owner's real gh account are
# never contacted by the tests. tag and publish require an explicit --confirm.
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
cd "$repo_root"

cleanup_dirs=()
cleanup() {
  local dir
  if ((${#cleanup_dirs[@]})); then
    for dir in "${cleanup_dirs[@]}"; do
      [[ -n "$dir" ]] && rm -rf -- "$dir"
    done
  fi
}
trap cleanup EXIT

die() {
  echo "release.sh: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage:
  release.sh check [--settings <file>]
  release.sh prepare <version> [--settings <file>]
  release.sh build
  release.sh tag <version> --confirm [--settings <file>]
  release.sh publish <version> --confirm [--settings <file>]

<version> is a beta or rc version such as 0.1.0-beta.2 (a leading v is accepted).
Settings come from --settings <file> or RELEASE_SETTINGS.
EOF
}

toolchain_channel() {
  awk -F'"' '/^channel[[:space:]]*=/{print $2; exit}' rust-toolchain.toml
}

version_from_cargo() {
  awk '
    /^\[workspace\.package\][[:space:]]*$/ { in_package=1; next }
    in_package && /^\[/ { in_package=0 }
    in_package && /^[[:space:]]*version[[:space:]]*=/ {
      line=$0
      sub(/^[^=]*=[[:space:]]*"/, "", line)
      sub(/".*/, "", line)
      print line
      exit
    }
  ' Cargo.toml
}

normalize_version() {
  local raw=${1:-}
  local version=${raw#v}
  [[ -n "$version" ]] || die "missing version"
  if ! node --input-type=module -e "import {validateTag} from './ci/package.mjs'; validateTag(process.argv[1]);" "v$version" >/dev/null 2>&1; then
    die "invalid release version '$raw' (use a beta or rc version like 0.1.0-beta.2)"
  fi
  printf '%s\n' "$version"
}

step_ok() {
  local label=$1 description=$2
  printf 'ok      %-12s %s\n' "$label" "$description"
}

step_fail() {
  local label=$1 description=$2
  printf 'FAILED  %-12s %s\n' "$label" "$description"
  check_failed=1
}

run_named_step() {
  local label=$1 description=$2
  shift 2
  local output
  if output=$("$@" 2>&1); then
    step_ok "$label" "$description"
  else
    step_fail "$label" "$description"
    if [[ -n "$output" ]]; then
      printf '%s\n' "$output" | sed 's/^/    /' >&2
    fi
  fi
}

run_function_step() {
  local label=$1 description=$2 function_name=$3
  shift 3
  local output
  if output=$("$function_name" "$@" 2>&1); then
    step_ok "$label" "$description"
    if [[ -n "$output" ]]; then
      printf '%s\n' "$output" | sed 's/^/    /'
    fi
  else
    step_fail "$label" "$description"
    if [[ -n "$output" ]]; then
      printf '%s\n' "$output" | sed 's/^/    /' >&2
    fi
  fi
}

list_untracked_files() {
  git ls-files --others -- . \
    ':(exclude)target' \
    ':(exclude)dist-release' \
    ':(exclude)ui/node_modules' \
    ':(exclude)ui/dist-mock' \
    ':(exclude)ui/server-data' \
    ':(exclude)ui/test-results' \
    ':(exclude)ui/test-results-server' \
    ':(exclude)ui/test-results-visual' \
    ':(exclude)ui/test-results-mockup' \
    ':(exclude)ui/shots' \
    ':(exclude)ui/playwright-report' \
    ':(exclude)ui-mockup/node_modules' \
    ':(exclude)screenshots' \
    ':(exclude)artifacts' \
    ':(exclude)test-artifacts' \
    ':(exclude)test-results' \
    ':(exclude)playwright-report' \
    ':(exclude)coverage'
}

redact_url() {
  local url=${1:-}
  if [[ "$url" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@]*@(.*)$ ]]; then
    url="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
  elif [[ "$url" =~ ^[^/@:]+@([^/:]+:.*)$ ]]; then
    url="${BASH_REMATCH[1]}"
  fi
  printf '%s\n' "$url"
}

origin_fetch_url() {
  local output urls=()
  if ! output=$(git config --get-all remote.origin.url 2>&1); then
    printf 'origin remote URL is missing\n'
    return 1
  fi
  mapfile -t urls <<<"$output"
  if ((${#urls[@]} != 1)) || [[ -z "${urls[0]}" ]]; then
    printf 'origin must have exactly one remote.origin.url (found %s)\n' "${#urls[@]}"
    return 1
  fi
  printf '%s\n' "${urls[0]}"
}

check_branch() {
  local mode=${1:-main}
  local problems=()
  local status branch head head_local origin_main remote_main remote_output
  if ! status=$(git status --porcelain --untracked-files=all 2>&1); then
    problems+=("git status failed: $status")
  elif [[ -n "$status" ]]; then
    problems+=("working tree is not clean")
    problems+=("$status")
  fi
  local untracked_files
  if ! untracked_files=$(list_untracked_files 2>&1); then
    problems+=("git ls-files failed: $untracked_files")
  elif [[ -n "$untracked_files" ]]; then
    problems+=("working tree contains untracked or ignored build inputs")
    problems+=("$untracked_files")
  fi
  if ! branch=$(git symbolic-ref --quiet --short HEAD); then
    problems+=("HEAD is detached")
    branch=""
  fi
  if [[ "$mode" == "prepare" ]]; then
    if [[ "$branch" == "main" ]]; then
      problems+=("prepare check must run on the new release branch, not main")
    fi
    if [[ -n "$branch" ]]; then
      if ! git merge-base --is-ancestor main HEAD 2>/dev/null; then
        problems+=("release branch $branch is not based on main")
      fi
    fi
    if ! head_local=$(git rev-parse --verify --quiet main); then
      problems+=("local main is missing")
    fi
    if ! remote_output=$(git ls-remote origin refs/heads/main); then
      problems+=("cannot read origin main from origin")
    else
      remote_main=$(printf '%s\n' "$remote_output" | awk '$2 == "refs/heads/main" { print $1 }')
      if [[ -z "$remote_main" ]]; then
        problems+=("origin has no refs/heads/main")
      elif [[ -n "${head_local:-}" && "$remote_main" != "$head_local" ]]; then
        problems+=("local main $head_local is not equal to origin main $remote_main")
      fi
    fi
  else
    if [[ "$branch" != "main" ]]; then
      problems+=("current branch is '${branch:-detached}', expected main")
    fi
    if ! head_local=$(git rev-parse --verify --quiet main); then
      problems+=("local main is missing")
    fi
    if ! origin_main=$(git rev-parse --verify --quiet origin/main); then
      problems+=("origin/main is missing")
    fi
    if ! remote_output=$(git ls-remote origin refs/heads/main); then
      problems+=("cannot read origin main from origin")
      remote_main=""
    else
      remote_main=$(printf '%s\n' "$remote_output" | awk '$2 == "refs/heads/main" { print $1 }')
      if [[ -z "$remote_main" ]]; then
        problems+=("origin has no refs/heads/main")
      fi
    fi
    if [[ -n "${head_local:-}" && -n "${origin_main:-}" && "$head_local" != "$origin_main" ]]; then
      problems+=("local main $head_local is not equal to origin/main $origin_main")
    fi
    if [[ -n "${head_local:-}" && -n "${remote_main:-}" && "$head_local" != "$remote_main" ]]; then
      problems+=("local main $head_local is not equal to origin main $remote_main")
    fi
    if [[ -n "${head_local:-}" ]]; then
      if ! head=$(git rev-parse HEAD); then
        problems+=("HEAD cannot be resolved")
      elif [[ "$head" != "$head_local" ]]; then
        problems+=("HEAD $head is not local main $head_local")
      fi
    fi
  fi
  if ((${#problems[@]})); then
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  printf 'clean tree on %s\n' "$branch"
}

check_version() {
  local problems=()
  local cargo_version
  cargo_version=$(version_from_cargo)
  if [[ -z "$cargo_version" ]]; then
    problems+=("Cargo.toml [workspace.package] version is missing")
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  local version_output
  if ! version_output=$(RELEASE_VERSION="$cargo_version" node --input-type=module <<'NODE' 2>&1
import {readFileSync} from 'node:fs';
const want = process.env.RELEASE_VERSION;
function readFile(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw Error(`${path} cannot be read`);
  }
}
const errors = [];
try {
  const lock = readFile('Cargo.lock');
  const blocks = lock.split(/^\[\[package\]\]\s*$/m).slice(1);
  const locals = blocks.map(block => ({
    name: block.match(/^name = "([^"]+)"/m)?.[1],
    version: block.match(/^version = "([^"]+)"/m)?.[1],
  })).filter(item => item.name && /^deliver-(cli|core|server|store)$/.test(item.name));
  if (locals.length !== 4) {
    errors.push(`expected 4 local deliver packages in Cargo.lock, found ${locals.length}`);
  } else {
    for (const item of locals) {
      if (item.version !== want) errors.push(`Cargo.lock ${item.name} ${item.version} != ${want}`);
    }
  }
} catch (error) {
  errors.push(error.message);
}
try {
  const ui = JSON.parse(readFile('ui/package.json'));
  if (!Object.prototype.hasOwnProperty.call(ui, 'version')) {
    errors.push('ui/package.json has no version field');
  } else if (ui.version !== want) {
    errors.push(`ui/package.json version ${ui.version} != ${want}`);
  }
} catch (error) {
  errors.push(error.message);
}
try {
  const lock = JSON.parse(readFile('ui/package-lock.json'));
  if (lock.version === undefined) {
    errors.push('ui/package-lock.json has no version field');
  } else if (lock.version !== want) {
    errors.push(`ui/package-lock.json version ${lock.version} != ${want}`);
  }
  const root = lock.packages?.[''];
  if (!root || typeof root !== 'object') {
    errors.push('ui/package-lock.json has no root package entry');
  } else if (root.version === undefined) {
    errors.push('ui/package-lock.json root package has no version field');
  } else if (root.version !== want) {
    errors.push(`ui/package-lock.json root package version ${root.version} != ${want}`);
  }
} catch (error) {
  errors.push(error.message);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
NODE
  ); then
    problems+=("$version_output")
  fi
  local heading="## [$cargo_version]"
  if ! awk -v heading="$heading" 'index($0, heading) == 1 { found=1 } END { exit !found }' CHANGELOG.md; then
    problems+=("CHANGELOG.md has no section for $cargo_version")
  fi
  if ((${#problems[@]})); then
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  printf 'version %s agrees across Cargo.toml, Cargo.lock, ui/package.json, ui/package-lock.json and CHANGELOG.md\n' "$cargo_version"
}

check_ui_dist() {
  local ui_status_after build_output
  if ! build_output=$(npm --prefix ui run build 2>&1); then
    printf 'npm --prefix ui run build failed:\n%s\n' "$build_output"
    return 1
  fi
  if ! ui_status_after=$(git status --porcelain --untracked-files=all -- ui/dist 2>&1); then
    printf 'git status failed for ui/dist: %s\n' "$ui_status_after"
    return 1
  fi
  if [[ "$ui_status_after" != "$check_ui_status_initial" ]]; then
    if [[ -z "$check_ui_status_initial" ]]; then
      git restore --source=HEAD --worktree -- ui/dist 2>/dev/null || true
      git clean -fdq -- ui/dist 2>/dev/null || true
    fi
    printf 'ui/dist changed during check; the fresh build does not match committed files:\n%s\n' "$ui_status_after"
    return 1
  fi
  printf 'ui/dist matches a fresh build\n'
}

find_secret_scan() {
  local candidate
  for candidate in \
    ci/secret-scan.sh scripts/secret-scan.sh ci/history-scan.sh scripts/history-scan.sh \
    ci/secret-scan.mjs scripts/secret-scan.mjs ci/history-scan.mjs scripts/history-scan.mjs; do
    if [[ -f "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 0
}

check_secret_scan() {
  local problems=()
  if [[ ! -f ci/public-audit.mjs ]]; then
    problems+=("ci/public-audit.mjs is missing; no history secret scanner available")
  else
    local scan_output
    if ! scan_output=$(node --input-type=module <<'NODE' 2>&1
import {spawnSync} from 'node:child_process';
const run = spawnSync(process.execPath, ['ci/public-audit.mjs', '--history', '--json'], {
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
});
let data;
try {
  data = JSON.parse(run.stdout);
} catch {
  const detail = run.stderr ? run.stderr.trim().slice(0, 400) : '';
  console.error('public-audit --history --json failed to return JSON' + (detail ? ': ' + detail : ''));
  process.exit(1);
}
if (data && data.error) {
  console.error('public-audit --history failed: ' + data.error);
  process.exit(1);
}
if (!data || !Array.isArray(data.findings)) {
  console.error('public-audit --history JSON is missing findings');
  process.exit(1);
}
const secrets = data.findings.filter(item => item && item.class === 'secret');
if (secrets.length) {
  console.error(`public-audit --history found ${secrets.length} secret finding(s)`);
  for (const item of secrets.slice(0, 10)) {
    console.error('  ' + String(item.location).slice(0, 160));
  }
  process.exit(1);
}
console.log('public-audit --history found 0 secret findings');
NODE
    ); then
      problems+=("$scan_output")
    else
      printf '%s\n' "$scan_output"
    fi
  fi
  local script
  script=$(find_secret_scan)
  if [[ -n "$script" ]]; then
    local script_output script_status=0
    case "$script" in
      *.mjs|*.js) script_output=$(node "$script" 2>&1) || script_status=$? ;;
      *.sh) script_output=$(bash "$script" 2>&1) || script_status=$? ;;
      *) script_output=$("$script" 2>&1) || script_status=$? ;;
    esac
    if ((script_status != 0)); then
      problems+=("$script failed: $script_output")
    else
      printf '%s ok\n' "$script"
    fi
  fi
  if ((${#problems[@]})); then
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  return 0
}

run_check() {
  local mode=${1:-main}
  local settings=${2:-}
  local check_tmp="$repo_root/dist-release/.check-$$-$RANDOM"
  cleanup_dirs+=("$check_tmp")
  mkdir -p "$check_tmp"
  export TMPDIR="$check_tmp"
  if ! check_ui_status_initial=$(git status --porcelain --untracked-files=all -- ui/dist 2>&1); then
    check_ui_status_initial="git status failed: $check_ui_status_initial"
  fi
  check_failed=0
  run_function_step "branch" "git status, branch main, origin/main and origin main" "check_branch" "$mode"
  run_function_step "version" "Cargo.toml, Cargo.lock, ui/package.json, ui/package-lock.json and CHANGELOG.md" "check_version"
  run_named_step "cargo-fmt" "cargo fmt --all --check" cargo fmt --all --check
  run_named_step "cargo-clippy" "cargo clippy --locked --workspace --all-targets -- -D warnings" \
    cargo clippy --locked --workspace --all-targets -- -D warnings
  run_named_step "cargo-test" "cargo test --locked --workspace" cargo test --locked --workspace
  run_named_step "ui-gate" "bash ci/ui-gate.sh" bash ci/ui-gate.sh
  run_named_step "node-test" "node --test ci/*.test.mjs" node --test ci/*.test.mjs
  run_function_step "ui-dist" "npm --prefix ui run build and git status ui/dist" "check_ui_dist"
  run_named_step "trace" "node ci/trace.mjs" node ci/trace.mjs
  if [[ -z "$settings" ]]; then
    step_fail "public-audit" "settings missing: pass --settings <file> or set RELEASE_SETTINGS; ci/public-audit.mjs cannot be ready without settings"
  elif [[ ! -f "$settings" ]]; then
    step_fail "public-audit" "settings file not found: $settings"
  else
    run_named_step "public-audit" "node ci/public-audit.mjs --settings $settings" node ci/public-audit.mjs --settings "$settings"
  fi
  run_function_step "secret-scan" "node ci/public-audit.mjs --history --json secret findings and any ci/ scanner" "check_secret_scan"
  return "$check_failed"
}

cmd_check() {
  local settings_file=${RELEASE_SETTINGS:-}
  while (($#)); do
    case "$1" in
      --settings)
        (($# >= 2)) || die "--settings needs a file"
        settings_file=$2
        shift 2
        ;;
      --settings=*)
        settings_file=${1#--settings=}
        shift
        ;;
      *) die "check: unknown argument $1" ;;
    esac
  done
  run_check main "$settings_file"
}

prepare_files() {
  local apply=$1 version=$2
  RELEASE_APPLY="$apply" RELEASE_VERSION="$version" node --input-type=module <<'NODE'
import {readFileSync, writeFileSync} from 'node:fs';
const apply = process.env.RELEASE_APPLY !== '0';
const version = process.env.RELEASE_VERSION;

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw Error(`${path} cannot be read`);
  }
}

const writes = new Map();

{
  const lines = readText('Cargo.toml').split('\n');
  let inPackage = false;
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\[workspace\.package\]\s*$/.test(lines[i])) { inPackage = true; continue; }
    if (inPackage && /^\[/.test(lines[i])) inPackage = false;
    if (inPackage && /^version\s*=\s*"/.test(lines[i])) {
      lines[i] = `version = "${version}"`;
      changed = true;
      break;
    }
  }
  if (!changed) throw Error('Cargo.toml workspace version not found');
  writes.set('Cargo.toml', lines.join('\n'));
}

{
  const lines = readText('Cargo.lock').split('\n');
  let inPackage = false;
  let localPackage = false;
  let changed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\[\[package\]\]\s*$/.test(line)) { inPackage = true; localPackage = false; continue; }
    if (!inPackage) continue;
    const name = line.match(/^name = "([^"]+)"/)?.[1];
    if (name !== undefined) {
      localPackage = /^deliver-(cli|core|server|store)$/.test(name);
      continue;
    }
    if (localPackage && /^version = "/.test(line)) {
      lines[i] = `version = "${version}"`;
      changed += 1;
      localPackage = false;
    }
  }
  if (changed !== 4) throw Error(`expected to update 4 local Cargo.lock packages, updated ${changed}`);
  writes.set('Cargo.lock', lines.join('\n'));
}

{
  let pkg;
  try {
    pkg = JSON.parse(readText('ui/package.json'));
  } catch (error) {
    throw Error(`ui/package.json cannot be parsed: ${error.message}`);
  }
  const {name, version: _oldVersion, ...rest} = pkg;
  if (!name) throw Error('ui/package.json has no name');
  const next = {name, version, ...rest};
  writes.set('ui/package.json', JSON.stringify(next, null, 2) + '\n');
}

{
  let lock;
  try {
    lock = JSON.parse(readText('ui/package-lock.json'));
  } catch (error) {
    throw Error(`ui/package-lock.json cannot be parsed: ${error.message}`);
  }
  const {name, version: _oldVersion, ...rest} = lock;
  if (!name) throw Error('ui/package-lock.json has no name');
  if (!lock.packages || typeof lock.packages[''] !== 'object' || lock.packages[''] === null) {
    throw Error('ui/package-lock.json has no root package entry');
  }
  const root = lock.packages[''];
  const {name: rootName, version: _rootOldVersion, ...rootRest} = root;
  const next = {name, version, ...rest};
  next.packages = {
    ...lock.packages,
    '': {name: rootName ?? name, version, ...rootRest},
  };
  writes.set('ui/package-lock.json', JSON.stringify(next, null, 2) + '\n');
}

{
  const lines = readText('CHANGELOG.md').split('\n');
  if (lines.some(line => line.startsWith(`## [${version}]`))) {
    throw Error(`CHANGELOG.md already has a section for ${version}`);
  }
  const start = lines.findIndex(line => /^## \[Unreleased\]\s*$/.test(line));
  if (start < 0) throw Error('CHANGELOG.md has no Unreleased section');
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i])) { end = i; break; }
  }
  const content = lines.slice(start + 1, end);
  while (content.length && content[0].trim() === '') content.shift();
  while (content.length && content[content.length - 1].trim() === '') content.pop();
  if (!content.length) throw Error('CHANGELOG.md Unreleased section is empty');
  const heading = `## [${version}]`;
  const output = [
    ...lines.slice(0, start + 1),
    '',
    heading,
    '',
    ...content,
    '',
    ...lines.slice(end),
  ];
  writes.set('CHANGELOG.md', output.join('\n'));
}

if (apply) {
  for (const [path, content] of writes) writeFileSync(path, content);
}
NODE
}

cmd_prepare() {
  local version="" settings_file=${RELEASE_SETTINGS:-} arg
  while (($#)); do
    arg=$1
    case "$arg" in
      --settings)
        (($# >= 2)) || die "--settings needs a file"
        settings_file=$2
        shift 2
        ;;
      --settings=*)
        settings_file=${arg#--settings=}
        shift
        ;;
      -*)
        die "prepare: unknown option: $arg"
        ;;
      *)
        if [[ -n "$version" ]]; then die "prepare takes one version"; fi
        version=$arg
        shift
        ;;
    esac
  done
  [[ -n "$version" ]] || die "prepare needs one version: release.sh prepare <version>"
  version=$(normalize_version "$version")
  local branch_message
  if ! branch_message=$(check_branch main 2>&1); then
    die "prepare requires a clean main equal to origin main: $branch_message"
  fi
  local current_version branch
  current_version=$(version_from_cargo)
  if [[ "$version" == "$current_version" ]]; then
    die "version $version is already current"
  fi
  local newest_version
  newest_version=$(printf '%s\n%s\n' "$current_version" "$version" | LC_ALL=C sort -V | tail -n 1)
  if [[ "$newest_version" != "$version" ]]; then
    die "version $version must be newer than current version $current_version"
  fi
  if git rev-parse --verify --quiet "refs/tags/v$version" >/dev/null; then
    die "tag v$version already exists"
  fi
  local prepare_remote_output prepare_remote_present
  if ! prepare_remote_output=$(git ls-remote --tags origin "refs/tags/v$version"); then
    die "cannot read origin tags for v$version"
  fi
  prepare_remote_present=$(printf '%s\n' "$prepare_remote_output" | awk -v ref="refs/tags/v$version" '$2 == ref { print $1 }')
  if [[ -n "$prepare_remote_present" ]]; then
    die "tag v$version already exists on origin"
  fi
  branch="release/v$version"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    die "branch $branch already exists"
  fi
  local validation_output
  if ! validation_output=$(prepare_files 0 "$version" 2>&1); then
    die "prepare validation failed: $validation_output"
  fi
  git checkout -q -b "$branch"
  local apply_output
  if ! apply_output=$(prepare_files 1 "$version" 2>&1); then
    die "prepare failed to update files: $apply_output"
  fi
  git add Cargo.toml Cargo.lock ui/package.json ui/package-lock.json CHANGELOG.md
  git commit -q -m "chore(release): prepare $version"
  echo "release.sh: prepared $version on branch $branch at $(git rev-parse --short HEAD)"
  if ! run_check prepare "$settings_file"; then
    die "check failed on release branch $branch; fix the failures before opening the pull request"
  fi
  echo "release.sh: check passed on $branch; push the branch and open a pull request"
}

target_skip_reason() {
  local target=$1
  local host_arch=${host_target%%-*}
  local target_arch=${target%%-*}
  local reasons=()
  case "$target" in
    *-apple-darwin)
      if [[ "$host_target" != *-apple-darwin ]]; then
        reasons+=("macOS target needs a macOS SDK and toolchain and cannot be built on $host_target")
      fi
      ;;
    *-pc-windows-msvc)
      if [[ "$host_target" != *windows* ]]; then
        reasons+=("Windows MSVC target needs a Windows/MSVC toolchain and cannot be built on $host_target")
      fi
      ;;
  esac
  if [[ "$target_arch" != "$host_arch" ]]; then
    reasons+=("cross-architecture build requires a native $target_arch runner and linker")
  fi
  if ! grep -qxF -- "$target" <<<"$installed_targets"; then
    reasons+=("Rust target $target is not installed for toolchain $toolchain")
  fi
  if [[ "$target" == *musl ]] && ! command -v musl-gcc >/dev/null 2>&1; then
    reasons+=("musl-gcc is not installed (needed for static SQLite and the native linker)")
  fi
  if ((${#reasons[@]})); then
    local joined="" reason
    for reason in "${reasons[@]}"; do
      if [[ -n "$joined" ]]; then joined="$joined; "; fi
      joined="$joined$reason"
    done
    printf '%s' "$joined"
    return 1
  fi
  return 0
}

detect_glibc() {
  local exe=$1 target=$2 version=""
  if [[ "$target" != *-linux-gnu ]]; then
    return 0
  fi
  if command -v objdump >/dev/null 2>&1; then
    version=$(objdump -T "$exe" 2>/dev/null | sed -n 's/.*GLIBC_\([0-9][0-9.]*\).*/\1/p' | LC_ALL=C sort -V | tail -n 1 || true)
  fi
  if [[ -z "$version" ]] && command -v readelf >/dev/null 2>&1; then
    version=$(readelf --version-info "$exe" 2>/dev/null | sed -n 's/.*GLIBC_\([0-9][0-9.]*\).*/\1/p' | LC_ALL=C sort -V | tail -n 1 || true)
  fi
  printf '%s' "$version"
}

cmd_build() {
  if (($# != 0)); then
    die "build takes no arguments"
  fi
  if [[ "$repo_root" == *[[:space:]]* || "$HOME" == *[[:space:]]* ]]; then
    die "build cannot remap paths containing whitespace; move the checkout and set HOME without spaces"
  fi
  local status
  if ! status=$(git status --porcelain --untracked-files=all 2>&1); then
    die "git status failed: $status"
  fi
  if [[ -n "$status" ]]; then
    die "build requires a clean checkout of the exact commit; working tree is not clean"
  fi
  local untracked_files
  if ! untracked_files=$(list_untracked_files 2>&1); then
    die "git ls-files failed: $untracked_files"
  fi
  if [[ -n "$untracked_files" ]]; then
    die "build inputs contain untracked or ignored files: $untracked_files"
  fi
  local version tag toolchain
  version=$(version_from_cargo)
  [[ -n "$version" ]] || die "Cargo.toml workspace version is missing"
  if ! node --input-type=module -e "import {validateTag} from './ci/package.mjs'; validateTag(process.argv[1]);" "v$version" >/dev/null 2>&1; then
    die "current version '$version' is not a valid beta or rc release version"
  fi
  tag="v$version"
  toolchain=$(toolchain_channel)
  [[ -n "$toolchain" ]] || die "rust-toolchain.toml has no channel"
  local host_target installed_targets
  if ! host_target=$(rustc +"$toolchain" -vV | awk '/^host: /{host=$2} END{print host}'); then
    die "cannot determine the host target for toolchain $toolchain"
  fi
  [[ -n "$host_target" ]] || die "cannot determine the host target for toolchain $toolchain"
  installed_targets=$(rustup target list --installed --toolchain "$toolchain" 2>/dev/null || true)
  local official_targets=()
  mapfile -t official_targets < <(node --input-type=module -e "import {targets} from './ci/package.mjs'; for (const target of targets) console.log(target);")
  ((${#official_targets[@]})) || die "ci/package.mjs did not list any release targets"

  local build_targets=() skipped_targets=() skipped_reasons=()
  local target skip_reason
  for target in "${official_targets[@]}"; do
    if skip_reason=$(target_skip_reason "$target"); then
      build_targets+=("$target")
    else
      skipped_targets+=("$target")
      skipped_reasons+=("$skip_reason")
    fi
  done
  local host_listed=0
  for target in "${official_targets[@]}"; do
    if [[ "$target" == "$host_target" ]]; then host_listed=1; fi
  done
  if ((host_listed == 0)); then
    if skip_reason=$(target_skip_reason "$host_target"); then
      build_targets+=("$host_target")
    else
      skipped_targets+=("$host_target")
      skipped_reasons+=("$skip_reason")
    fi
  fi
  if ((${#build_targets[@]} == 0)); then
    die "no release target can be built on this machine"
  fi

  local sha tree
  sha=$(git rev-parse HEAD)
  tree=$(git rev-parse 'HEAD^{tree}')
  local out_dir="dist-release/$version"
  local work_root="dist-release/.work-$version-$$"
  local stage_dir="dist-release/.stage-$version-$$"
  mkdir -p "$work_root/scratch" "$stage_dir"
  cleanup_dirs+=("$work_root" "$stage_dir")
  export TMPDIR="$repo_root/$work_root/scratch"

  local built_targets=() archive_names=() archive_digests=() archive_sizes=() archive_glibcs=()
  local overall_glibc=""

  for target in "${build_targets[@]}"; do
    local archive_name="deliver-$tag-$target"
    local first_exe="" first_hash=""
    local run target_dir flags exe hash glibc_required
    for run in 1 2; do
      target_dir="$repo_root/$work_root/target-$run-$target"
      flags="--remap-path-prefix=$repo_root=/src/deliver --remap-path-prefix=$HOME=/src/cargo"
      case "$target" in
        *musl) flags="$flags -C linker=musl-gcc" ;;
        *msvc) flags="$flags -C target-feature=+crt-static" ;;
      esac
      local build_env=(
        CARGO_TARGET_DIR="$target_dir"
        RUSTFLAGS="$flags"
        DELIVER_RELEASE_CANARY=DELIVER_RELEASE_CANARY
        TMPDIR="$repo_root/$work_root/scratch"
      )
      if [[ "$target" == *musl ]]; then
        build_env+=(CC=musl-gcc)
      fi
      echo "release.sh: building $target (run $run/2) with toolchain $toolchain"
      echo "release.sh: RUSTFLAGS=\"$flags\" DELIVER_RELEASE_CANARY=DELIVER_RELEASE_CANARY cargo +$toolchain build --release --locked -p deliver-cli --target $target"
      if ! env "${build_env[@]}" cargo +"$toolchain" build --release --locked -p deliver-cli --target "$target"; then
        die "build failed for $target"
      fi
      exe="$target_dir/$target/release/deliver"
      if [[ "$target" == *windows* ]]; then
        exe="${exe}.exe"
      fi
      [[ -f "$exe" ]] || die "build did not produce $exe for $target"
      hash=$(sha256sum "$exe" | awk '{print $1}')
      if ((run == 1)); then
        first_exe=$exe
        first_hash=$hash
      elif [[ "$hash" != "$first_hash" ]]; then
        die "reproducibility check failed for $target: run 1 $first_hash != run 2 $hash"
      fi
    done
    if ! node --input-type=module -e "import {readFileSync} from 'node:fs'; import {scan} from './ci/package.mjs'; scan(readFileSync(process.argv[1]), ['DELIVER_RELEASE_CANARY']);" "$first_exe"; then
      die "built binary for $target contains a canary marker or host path"
    fi
    glibc_required=$(detect_glibc "$first_exe" "$target")
    if [[ "$target" == *-linux-gnu && -z "$glibc_required" ]]; then
      die "could not determine the minimum glibc version for $target from $first_exe using objdump or readelf"
    fi
    if [[ -n "$glibc_required" ]]; then
      if [[ -z "$overall_glibc" ]] || [[ "$(printf '%s\n%s\n' "$overall_glibc" "$glibc_required" | LC_ALL=C sort -V | tail -n 1)" == "$glibc_required" ]]; then
        overall_glibc=$glibc_required
      fi
    fi
    echo "release.sh: reproducible $target: sha256 $first_hash"
    cp "$first_exe" "$stage_dir/$archive_name"
    chmod 0755 "$stage_dir/$archive_name"
    built_targets+=("$target")
    archive_names+=("$archive_name")
    archive_digests+=("$first_hash")
    archive_sizes+=("$(stat -c %s "$stage_dir/$archive_name")")
    archive_glibcs+=("$glibc_required")
  done

  (
    cd "$stage_dir"
    : > SHA256SUMS.txt
    for name in "${archive_names[@]}"; do
      sha256sum "$name" >> SHA256SUMS.txt
    done
    LC_ALL=C sort -k2 SHA256SUMS.txt > SHA256SUMS.txt.tmp
    mv SHA256SUMS.txt.tmp SHA256SUMS.txt
  )

  {
    printf '{\n'
    printf '  "version": "%s",\n' "$version"
    printf '  "tag": "%s",\n' "$tag"
    printf '  "sha": "%s",\n' "$sha"
    printf '  "tree": "%s",\n' "$tree"
    printf '  "toolchain": "%s",\n' "$toolchain"
    if [[ -n "$overall_glibc" ]]; then
      printf '  "glibc": "%s",\n' "$overall_glibc"
    else
      printf '  "glibc": null,\n'
    fi
    printf '  "reproducible": true,\n'
    printf '  "built": ['
    local i
    for i in "${!built_targets[@]}"; do
      if ((i > 0)); then printf ', '; fi
      printf '"%s"' "${built_targets[$i]}"
    done
    printf '],\n'
    printf '  "skipped": [\n'
    for i in "${!skipped_targets[@]}"; do
      printf '    {"target": "%s", "reason": "%s"}' "${skipped_targets[$i]}" "${skipped_reasons[$i]}"
      if ((i + 1 < ${#skipped_targets[@]})); then printf ',\n'; else printf '\n'; fi
    done
    printf '  ],\n'
    printf '  "files": [\n'
    for i in "${!archive_names[@]}"; do
      if [[ -n "${archive_glibcs[$i]}" ]]; then
        printf '    {"name": "%s", "target": "%s", "sha256": "%s", "size": %s, "glibc": "%s"}' \
          "${archive_names[$i]}" "${built_targets[$i]}" "${archive_digests[$i]}" "${archive_sizes[$i]}" "${archive_glibcs[$i]}"
      else
        printf '    {"name": "%s", "target": "%s", "sha256": "%s", "size": %s, "glibc": null}' \
          "${archive_names[$i]}" "${built_targets[$i]}" "${archive_digests[$i]}" "${archive_sizes[$i]}"
      fi
      if ((i + 1 < ${#archive_names[@]})); then printf ',\n'; else printf '\n'; fi
    done
    printf '  ]\n'
    printf '}\n'
  } > "$stage_dir/.build.json"

  rm -rf -- "$out_dir"
  mv "$stage_dir" "$out_dir"
  echo "release.sh: wrote $out_dir/SHA256SUMS.txt and build state for $version"
  for i in "${!built_targets[@]}"; do
    echo "release.sh: built ${built_targets[$i]} -> $out_dir/${archive_names[$i]} (sha256 ${archive_digests[$i]})"
  done
  for i in "${!skipped_targets[@]}"; do
    echo "release.sh: skipped ${skipped_targets[$i]}: ${skipped_reasons[$i]}"
  done
}

known_targets_csv() {
  local official host toolchain
  if ! official=$(node --input-type=module -e "import {targets} from './ci/package.mjs'; console.log(targets.join(','));" 2>/dev/null); then
    die "cannot read known release targets from ci/package.mjs"
  fi
  toolchain=$(toolchain_channel)
  host=""
  if [[ -n "$toolchain" ]] && command -v rustc >/dev/null 2>&1; then
    host=$(rustc +"$toolchain" -vV 2>/dev/null | awk '/^host: /{host=$2} END{print host}') || host=""
  fi
  if [[ -n "$host" ]]; then printf '%s,%s\n' "$official" "$host"; else printf '%s\n' "$official"; fi
}

verify_build_state_for() {
  local version=$1 expected_sha=$2 expected_tree=$3 context=$4
  local allowed_targets output
  allowed_targets=$(known_targets_csv)
  if ! output=$(RELEASE_VERSION="$version" RELEASE_SHA="$expected_sha" RELEASE_TREE="$expected_tree" RELEASE_TAG="v$version" RELEASE_ALLOWED_TARGETS="$allowed_targets" node --input-type=module <<'NODE' 2>&1
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const version = process.env.RELEASE_VERSION;
const sha = process.env.RELEASE_SHA;
const tree = process.env.RELEASE_TREE;
const tag = process.env.RELEASE_TAG;
const allowedTargets = new Set((process.env.RELEASE_ALLOWED_TARGETS ?? '').split(',').filter(Boolean));
const dir = `dist-release/${version}`;
function fail(message) { throw Error(message); }
try {
  let state;
  try {
    state = JSON.parse(readFileSync(`${dir}/.build.json`, 'utf8'));
  } catch {
    fail(`missing ${dir}/.build.json; run release.sh build first`);
  }
  if (state.version !== version) {
    fail(`build state version ${state.version} does not match ${version}; run release.sh build again`);
  }
  if (state.sha !== sha) {
    fail(`tree moved since build (built ${state.sha}, now ${sha}); run release.sh build again`);
  }
  if (state.tree !== tree) {
    fail(`tree moved since build (built tree ${state.tree}, now ${tree}); run release.sh build again`);
  }
  const files = Array.isArray(state.files) ? state.files : [];
  if (!files.length) fail('build state lists no files; run release.sh build again');
  const expected = new Set(files.map(item => item.name));
  expected.add('SHA256SUMS.txt');
  expected.add('.build.json');
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    fail(`missing ${dir}; run release.sh build first`);
  }
  for (const entry of entries) {
    if (!expected.has(entry)) fail(`unexpected file in ${dir}: ${entry}`);
  }
  for (const name of expected) {
    if (!entries.includes(name)) fail(`missing ${dir}/${name}; run release.sh build again`);
  }
  for (const file of files) {
    if (typeof file.name !== 'string' || !/^[a-zA-Z0-9][\w.-]*$/.test(file.name) ||
        typeof file.target !== 'string' || !allowedTargets.has(file.target) ||
        typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.size)) {
      fail('invalid build state file entry or unknown target');
    }
    if (file.name !== `deliver-${tag}-${file.target}`) {
      fail(`${file.name} does not match target label ${file.target}`);
    }
    if (file.glibc !== null && file.glibc !== undefined &&
        (typeof file.glibc !== 'string' || !/^\d+(\.\d+)+$/.test(file.glibc))) {
      fail(`invalid glibc label for ${file.name}`);
    }
    const bytes = readFileSync(`${dir}/${file.name}`);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== file.size || digest !== file.sha256) {
      fail(`${dir}/${file.name} does not match .build.json (hash or size changed)`);
    }
  }
  const fileTargets = files.map(item => item.target);
  if (!Array.isArray(state.built) || state.built.length !== fileTargets.length ||
      state.built.some((target, index) => target !== fileTargets[index])) {
    fail('build state built targets do not match files');
  }
  if (state.skipped !== undefined) {
    if (!Array.isArray(state.skipped)) fail('invalid skipped target list');
    for (const item of state.skipped) {
      if (!item || typeof item.target !== 'string' || !item.target ||
          typeof item.reason !== 'string' || !item.reason.trim()) {
        fail('invalid skipped target entry');
      }
    }
  }
  const sums = readFileSync(`${dir}/SHA256SUMS.txt`, 'utf8');
  const expectedSums = files
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(item => `${item.sha256}  ${item.name}\n`)
    .join('');
  if (sums !== expectedSums) {
    fail(`${dir}/SHA256SUMS.txt does not match .build.json`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
NODE
  ); then
    die "$context: $output"
  fi
  local glibc_rows=()
  mapfile -t glibc_rows < <(RELEASE_VERSION="$version" node -e '
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    for (const file of state.files ?? []) {
      console.log([file.name, file.target, file.glibc ?? ""].join("\t"));
    }
  ' "dist-release/$version/.build.json")
  local overall_actual="" row name target recorded actual
  for row in "${glibc_rows[@]}"; do
    IFS=$'\t' read -r name target recorded <<<"$row"
    actual=$(detect_glibc "dist-release/$version/$name" "$target")
    if [[ "$actual" != "$recorded" ]]; then
      die "$context: .build.json glibc label '$recorded' for $name does not match the binary minimum '$actual'; run release.sh build again"
    fi
    if [[ -n "$actual" ]]; then
      if [[ -z "$overall_actual" ]] || [[ "$(printf '%s\n%s\n' "$overall_actual" "$actual" | LC_ALL=C sort -V | tail -n 1)" == "$actual" ]]; then
        overall_actual=$actual
      fi
    fi
  done
  local state_overall
  state_overall=$(RELEASE_VERSION="$version" node -e '
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(state.glibc ?? "");
  ' "dist-release/$version/.build.json")
  if [[ "$state_overall" != "$overall_actual" ]]; then
    die "$context: .build.json glibc label '$state_overall' does not match the binary minimum '$overall_actual'; run release.sh build again"
  fi
}

assert_origin_push_matches_fetch() {
  local raw_fetch fetch_url push_output push_urls=() url safe_fetch safe_url
  if ! raw_fetch=$(origin_fetch_url 2>&1); then
    die "$raw_fetch"
  fi
  if ! fetch_url=$(git remote get-url origin 2>&1); then
    die "cannot read origin fetch URL: $(redact_url "$fetch_url")"
  fi
  safe_fetch=$(redact_url "$fetch_url")
  if ! push_output=$(git remote get-url --push --all origin 2>&1); then
    die "cannot read origin push URL: $(redact_url "$push_output")"
  fi
  mapfile -t push_urls <<<"$push_output"
  if ((${#push_urls[@]} == 0)) || [[ -z "${push_urls[0]}" ]]; then
    die "origin has no push URL"
  fi
  for url in "${push_urls[@]}"; do
    if [[ "$url" != "$fetch_url" ]]; then
      safe_url=$(redact_url "$url")
      die "origin push URL '$safe_url' differs from fetch URL '$safe_fetch'; refusing to push"
    fi
  done
}

cmd_tag() {
  local version="" confirm=0 settings_file=${RELEASE_SETTINGS:-} arg
  while (($#)); do
    arg=$1
    case "$arg" in
      --confirm) confirm=1; shift ;;
      --settings)
        (($# >= 2)) || die "--settings needs a file"
        settings_file=$2
        shift 2
        ;;
      --settings=*)
        settings_file=${arg#--settings=}
        shift
        ;;
      -*)
        die "unknown tag option: $arg"
        ;;
      *)
        if [[ -n "$version" ]]; then die "tag takes one version"; fi
        version=$arg
        shift
        ;;
    esac
  done
  if [[ -z "$version" ]]; then
    die "tag needs a version: release.sh tag <version> --confirm"
  fi
  version=$(normalize_version "$version")
  local tag="v$version"
  if ((confirm == 0)); then
    die "refusing to tag $tag without --confirm"
  fi
  local repo_version
  repo_version=$(version_from_cargo)
  if [[ "$repo_version" != "$version" ]]; then
    die "version $version does not match Cargo.toml version $repo_version"
  fi
  assert_origin_push_matches_fetch
  if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
    die "tag $tag already exists"
  fi
  local remote_tag_output remote_tag_present
  if ! remote_tag_output=$(git ls-remote --tags origin "refs/tags/$tag"); then
    die "cannot read origin tags: git ls-remote failed"
  fi
  remote_tag_present=$(printf '%s\n' "$remote_tag_output" | awk -v ref="refs/tags/$tag" '$2 == ref { print $1 }')
  if [[ -n "$remote_tag_present" ]]; then
    die "tag $tag already exists on origin"
  fi
  echo "release.sh: running check before tagging $tag"
  if ! run_check main "$settings_file"; then
    die "check is not green; refusing to tag $tag"
  fi
  local head tree
  head=$(git rev-parse HEAD)
  tree=$(git rev-parse 'HEAD^{tree}')
  verify_build_state_for "$version" "$head" "$tree" "tag $tag"
  git tag -a "$tag" -m "Release $tag" "$head"
  if ! git push --no-follow-tags origin "refs/tags/$tag"; then
    die "pushing tag $tag to origin failed; retry with: git push --no-follow-tags origin refs/tags/$tag"
  fi
  echo "release.sh: tagged $tag at $head and pushed only that tag"
}

origin_repo_from_url() {
  local url=$1 output
  if ! output=$(node -e '
    const url = process.argv[1].trim();
    let match = url.match(/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^?#]+)$/);
    if (!match) match = url.match(/^(?:[^@/]+@)?([^/:]+):([^?#]+)$/);
    const safe = url
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1")
      .replace(/^[^/@:]+@([^/:]+:)/, "$1");
    const bad = () => {
      console.error(`unsupported origin URL "${safe}"; expected github.com/<owner>/<repo>`);
      process.exit(1);
    };
    if (!match) bad();
    const host = match[1].toLowerCase();
    const path = match[2].replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
    const parts = path.split("/");
    if (host !== "github.com" || parts.length !== 2 || !parts[0] || !parts[1] ||
        parts[0] === "." || parts[0] === ".." || parts[1] === "." || parts[1] === ".." ||
        !/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) bad();
    process.stdout.write(`github.com/${parts[0]}/${parts[1]}`);
  ' "$url" 2>&1); then
    printf '%s\n' "$output"
    return 1
  fi
  printf '%s\n' "$output"
}

cmd_publish() {
  local version="" confirm=0 settings_file=${RELEASE_SETTINGS:-} arg
  while (($#)); do
    arg=$1
    case "$arg" in
      --confirm) confirm=1; shift ;;
      --settings)
        (($# >= 2)) || die "--settings needs a file"
        settings_file=$2
        shift 2
        ;;
      --settings=*)
        settings_file=${arg#--settings=}
        shift
        ;;
      -*)
        die "unknown publish option: $arg"
        ;;
      *)
        if [[ -n "$version" ]]; then die "publish takes one version"; fi
        version=$arg
        shift
        ;;
    esac
  done
  if [[ -z "$version" ]]; then
    die "publish needs a version: release.sh publish <version> --confirm"
  fi
  version=$(normalize_version "$version")
  local tag="v$version"
  if ((confirm == 0)); then
    die "refusing to publish $tag without --confirm"
  fi
  local repo_version
  repo_version=$(version_from_cargo)
  if [[ "$repo_version" != "$version" ]]; then
    die "version $version does not match Cargo.toml version $repo_version"
  fi
  local local_tag_commit tag_tree local_commit
  if ! local_tag_commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}"); then
    die "tag $tag does not exist locally; run release.sh tag $tag --confirm first"
  fi
  tag_tree=$(git rev-parse "$local_tag_commit^{tree}")
  local remote_tag_output remote_commit
  if ! remote_tag_output=$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}"); then
    die "cannot read origin tag $tag: git ls-remote failed"
  fi
  remote_commit=$(printf '%s\n' "$remote_tag_output" | awk -v ref="refs/tags/$tag" '$2 == (ref "^{}") { peeled=$1 } $2 == ref { direct=$1 } END { if (peeled != "") print peeled; else if (direct != "") print direct }')
  if [[ -z "$remote_commit" ]]; then
    die "tag $tag does not exist on origin; run release.sh tag $tag --confirm first"
  fi
  local_commit=$(git rev-parse "$local_tag_commit")
  if [[ "$remote_commit" != "$local_commit" ]]; then
    die "local tag $tag ($local_commit) and origin tag ($remote_commit) point at different commits"
  fi
  if ! git merge-base --is-ancestor "$local_tag_commit" refs/heads/main; then
    die "tag $tag is not on main"
  fi
  verify_build_state_for "$version" "$local_tag_commit" "$tag_tree" "publish $tag"

  local origin_url repo
  if ! origin_url=$(origin_fetch_url 2>&1); then
    die "$origin_url"
  fi
  if ! repo=$(origin_repo_from_url "$origin_url" 2>&1); then
    die "cannot use origin URL: $repo"
  fi

  if ! run_check main "$settings_file"; then
    die "check is not green; refusing to publish $tag"
  fi
  verify_build_state_for "$version" "$local_tag_commit" "$tag_tree" "publish $tag"

  local state_path="dist-release/$version/.build.json"
  local state_files=()
  mapfile -t state_files < <(node -e '
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    for (const file of state.files ?? []) console.log(file.name);
  ' "$state_path")
  local assets=()
  local name
  for name in "${state_files[@]}"; do
    assets+=("dist-release/$version/$name")
  done
  assets+=("dist-release/$version/SHA256SUMS.txt")

  local official_csv
  official_csv=$(node --input-type=module -e "import {targets} from './ci/package.mjs'; console.log(targets.join(','));")
  local gh_cmd="${GH:-gh}"
  if ! command -v "$gh_cmd" >/dev/null 2>&1 && [[ ! -x "$gh_cmd" ]]; then
    die "gh command '$gh_cmd' was not found; set GH to the right gh executable"
  fi
  local notes_file="dist-release/.notes-$version-$$.md"
  cleanup_dirs+=("$repo_root/$notes_file")
  RELEASE_VERSION="$version" RELEASE_TAG="$tag" RELEASE_STATE="$state_path" RELEASE_OFFICIAL="$official_csv" \
    node --input-type=module > "$notes_file" <<'NODE'
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const version = process.env.RELEASE_VERSION;
const tag = process.env.RELEASE_TAG;
const changelog = execFileSync('git', ['show', `${tag}:CHANGELOG.md`], {encoding: 'utf8'});
const lines = changelog.split('\n');
const prefix = `## [${version}]`;
const start = lines.findIndex(line => line === prefix || line.startsWith(prefix + ' ') || line.startsWith(prefix + '\t'));
if (start < 0) throw Error(`CHANGELOG.md at tag ${tag} has no section for ${version}`);
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^## \[/.test(lines[i])) { end = i; break; }
}
const content = lines.slice(start + 1, end).join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
const state = JSON.parse(readFileSync(process.env.RELEASE_STATE, 'utf8'));
const built = Array.isArray(state.built) ? state.built : [];
const official = (process.env.RELEASE_OFFICIAL ?? '').split(',').filter(Boolean);
const files = Array.isArray(state.files) ? state.files : [];
const localBuilds = files.filter(file => !official.includes(file.target));
const officialBuilt = official.filter(target => built.includes(target));
const officialMissing = official.filter(target => !built.includes(target));
const skipped = Array.isArray(state.skipped) ? state.skipped.map(item => item.target) : [];
const output = [content, '', '## Release files', ''];
if (built.length) output.push(`Built locally: ${built.join(', ')}.`);
else output.push('Built locally: none.');
for (const file of localBuilds) {
  if (file.target.endsWith('-linux-gnu')) {
    const arch = file.target.split('-')[0];
    const glibc = file.glibc ? ` (minimum glibc ${file.glibc}, GLIBC_${file.glibc})` : '';
    output.push(`This is a local build for Linux ${arch} with glibc${glibc}: ${file.name}. It is not one of the five official release targets.`);
  } else {
    output.push(`This is a local build for ${file.target}: ${file.name}. It is not one of the five official release targets.`);
  }
}
if (officialBuilt.length) output.push(`Official targets built locally: ${officialBuilt.join(', ')}.`);
else output.push('The five official targets were not built locally.');
if (officialMissing.length) {
  output.push(`Targets not built locally are installed from source: ${officialMissing.join(', ')}.`);
} else {
  output.push('All five official release targets were built locally.');
}
if (skipped.length) output.push(`Skipped targets: ${skipped.join(', ')}.`);
output.push(
  '',
  'Other systems install from source with `install.sh --from-source`.',
  '',
  '**Beta warning:** This is pre-release software, not a stable release. Back up your data before testing.',
  '',
  'Download all binaries and SHA256SUMS.txt into one directory. Verify before running:',
  '',
  'sha256sum -c SHA256SUMS.txt (macOS: shasum -a 256 -c SHA256SUMS.txt).',
  '',
  `Select deliver-${tag}-<target> for your OS and CPU. Rename it to deliver and run chmod +x deliver (Windows: rename to deliver.exe). Place it on PATH and check deliver --version.`,
);
process.stdout.write(output.join('\n') + '\n');
NODE

  local gh_args=(release create "$tag")
  gh_args+=("${assets[@]}")
  gh_args+=(--title "$tag" --notes-file "$notes_file" --verify-tag --repo "$repo")
  if [[ "$version" == *-* ]]; then
    gh_args+=(--prerelease)
  fi
  echo "release.sh: publishing $tag with $gh_cmd to $repo (${#assets[@]} files)"
  if ! "$gh_cmd" "${gh_args[@]}"; then
    die "gh release create failed for $tag"
  fi
  rm -f -- "$notes_file"
  echo "release.sh: published $tag as a release from tag $tag"
}

command=${1:-}
if (($#)); then
  shift
fi
case "$command" in
  check) cmd_check "$@" ;;
  prepare) cmd_prepare "$@" ;;
  build) cmd_build "$@" ;;
  tag) cmd_tag "$@" ;;
  publish) cmd_publish "$@" ;;
  ""|-h|--help|help) usage ;;
  *) usage >&2; die "unknown command: $command" ;;
esac
