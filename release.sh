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
  release.sh check
  release.sh prepare <version>
  release.sh build
  release.sh tag <version> --confirm
  release.sh publish <version> --confirm

<version> is a beta or rc version such as 0.1.0-beta.2 (a leading v is accepted).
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
  local output
  if output=$("$function_name" 2>&1); then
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

check_branch() {
  local problems=()
  local status branch head head_local origin_main
  status=$(git status --porcelain)
  if [[ -n "$status" ]]; then
    problems+=("working tree is not clean")
    problems+=("$status")
  fi
  if ! branch=$(git symbolic-ref --quiet --short HEAD); then
    problems+=("HEAD is detached")
    branch=""
  fi
  if [[ "${DELIVER_RELEASE_PREPARE_CHECK:-}" == "1" ]]; then
    if [[ "$branch" == "main" ]]; then
      problems+=("prepare check must run on the new release branch, not main")
    fi
    if [[ -n "$branch" ]]; then
      if ! git merge-base --is-ancestor main HEAD 2>/dev/null; then
        problems+=("release branch $branch is not based on main")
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
    if [[ -n "${head_local:-}" && -n "${origin_main:-}" ]]; then
      if [[ "$head_local" != "$origin_main" ]]; then
        problems+=("local main $head_local is not equal to origin/main $origin_main")
      fi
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
  local cargo_version ui_version
  cargo_version=$(version_from_cargo)
  if [[ -z "$cargo_version" ]]; then
    problems+=("Cargo.toml [workspace.package] version is missing")
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  local lock_output
  if ! lock_output=$(RELEASE_VERSION="$cargo_version" node --input-type=module <<'NODE' 2>&1
import {readFileSync} from 'node:fs';
const want = process.env.RELEASE_VERSION;
const lock = readFileSync('Cargo.lock', 'utf8');
const blocks = lock.split(/^\[\[package\]\]\s*$/m).slice(1);
const locals = blocks.map(block => ({
  name: block.match(/^name = "([^"]+)"/m)?.[1],
  version: block.match(/^version = "([^"]+)"/m)?.[1],
})).filter(item => item.name && /^deliver-(cli|core|server|store)$/.test(item.name));
if (locals.length !== 4) {
  console.error(`expected 4 local deliver packages in Cargo.lock, found ${locals.length}`);
  process.exit(1);
}
const wrong = locals.filter(item => item.version !== want);
if (wrong.length) {
  console.error(wrong.map(item => `Cargo.lock ${item.name} ${item.version} != ${want}`).join('\n'));
  process.exit(1);
}
NODE
  ); then
    problems+=("$lock_output")
  fi
  ui_version=$(node -e 'const p = JSON.parse(require("node:fs").readFileSync("ui/package.json", "utf8")); process.stdout.write(Object.prototype.hasOwnProperty.call(p, "version") ? String(p.version) : "");')
  if [[ -n "$ui_version" && "$ui_version" != "$cargo_version" ]]; then
    problems+=("ui/package.json version $ui_version != $cargo_version")
  fi
  local heading="## [$cargo_version]"
  if ! awk -v heading="$heading" 'index($0, heading) == 1 { found=1 } END { exit !found }' CHANGELOG.md; then
    problems+=("CHANGELOG.md has no section for $cargo_version")
  fi
  if ((${#problems[@]})); then
    printf '%s\n' "${problems[@]}"
    return 1
  fi
  printf 'version %s agrees across Cargo.toml, Cargo.lock, ui/package.json and CHANGELOG.md\n' "$cargo_version"
}

check_ui_dist() {
  local ui_status_before ui_status_after build_output
  ui_status_before=$(git status --porcelain --untracked-files=all -- ui/dist)
  if ! build_output=$(npm --prefix ui run build 2>&1); then
    printf 'npm --prefix ui run build failed:\n%s\n' "$build_output"
    return 1
  fi
  ui_status_after=$(git status --porcelain --untracked-files=all -- ui/dist)
  if [[ -n "$ui_status_after" ]]; then
    if [[ -z "$ui_status_before" ]]; then
      git restore --source=HEAD --worktree -- ui/dist 2>/dev/null || true
      git clean -fdq -- ui/dist 2>/dev/null || true
    fi
    printf 'ui/dist does not match a fresh build:\n%s\n' "$ui_status_after"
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

run_check() {
  check_failed=0
  run_function_step "branch" "git status, branch main and origin/main" "check_branch"
  run_function_step "version" "Cargo.toml, Cargo.lock, ui/package.json and CHANGELOG.md" "check_version"
  run_named_step "cargo-fmt" "cargo fmt --all --check" cargo fmt --all --check
  run_named_step "cargo-clippy" "cargo clippy --locked --workspace --all-targets -- -D warnings" \
    cargo clippy --locked --workspace --all-targets -- -D warnings
  run_named_step "cargo-test" "cargo test --locked --workspace" cargo test --locked --workspace
  run_named_step "ui-gate" "bash ci/ui-gate.sh" bash ci/ui-gate.sh
  run_named_step "node-test" "node --test ci/*.test.mjs" node --test ci/*.test.mjs
  run_function_step "ui-dist" "npm --prefix ui run build and git status ui/dist" "check_ui_dist"
  run_named_step "trace" "node ci/trace.mjs" node ci/trace.mjs
  run_named_step "public-audit" "node ci/public-audit.mjs" node ci/public-audit.mjs
  local secret_script
  secret_script=$(find_secret_scan)
  if [[ -z "$secret_script" ]]; then
    step_ok "secret-scan" "no dedicated secret scan script; public-audit scans secret patterns"
  else
    case "$secret_script" in
      *.mjs|*.js) run_named_step "secret-scan" "node $secret_script" node "$secret_script" ;;
      *.sh) run_named_step "secret-scan" "bash $secret_script" bash "$secret_script" ;;
      *) run_named_step "secret-scan" "$secret_script" "$secret_script" ;;
    esac
  fi
  return "$check_failed"
}

cmd_check() {
  if (($# != 0)); then
    die "check takes no arguments"
  fi
  run_check
}

cmd_prepare() {
  if (($# != 1)); then
    die "prepare needs one version: release.sh prepare <version>"
  fi
  local version branch current_version branch_message
  version=$(normalize_version "$1")
  if ! branch_message=$(check_branch 2>&1); then
    die "prepare requires a clean main equal to origin/main: $branch_message"
  fi
  local current_branch
  current_branch=$(git symbolic-ref --quiet --short HEAD) || die "prepare needs a branch checkout"
  if [[ "$current_branch" != "main" ]]; then
    die "prepare must start on main (current branch '$current_branch')"
  fi
  current_version=$(version_from_cargo)
  if [[ "$version" == "$current_version" ]]; then
    die "version $version is already current"
  fi
  if awk -v prefix="## [$version]" 'index($0, prefix) == 1 { found=1 } END { exit !found }' CHANGELOG.md; then
    die "CHANGELOG.md already has a section for $version"
  fi
  branch="release/v$version"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    die "branch $branch already exists"
  fi
  git checkout -q -b "$branch"
  RELEASE_VERSION="$version" RELEASE_DATE="$(date +%F)" node --input-type=module <<'NODE'
import {readFileSync, writeFileSync} from 'node:fs';
const version = process.env.RELEASE_VERSION;
const date = process.env.RELEASE_DATE;

{
  const lines = readFileSync('Cargo.toml', 'utf8').split('\n');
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
  writeFileSync('Cargo.toml', lines.join('\n'));
}

{
  const lines = readFileSync('Cargo.lock', 'utf8').split('\n');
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
  writeFileSync('Cargo.lock', lines.join('\n'));
}

{
  const pkg = JSON.parse(readFileSync('ui/package.json', 'utf8'));
  const {name, ...rest} = pkg;
  const next = {name, version, ...rest};
  writeFileSync('ui/package.json', JSON.stringify(next, null, 2) + '\n');
}

{
  const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');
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
  const heading = `## [${version}] - ${date}`;
  const output = [
    ...lines.slice(0, start + 1),
    '',
    heading,
    '',
    ...content,
    '',
    ...lines.slice(end),
  ];
  writeFileSync('CHANGELOG.md', output.join('\n'));
}
NODE
  git add Cargo.toml Cargo.lock ui/package.json CHANGELOG.md
  git commit -q -m "chore(release): prepare $version"
  echo "release.sh: prepared $version on branch $branch at $(git rev-parse --short HEAD)"
  if ! DELIVER_RELEASE_PREPARE_CHECK=1 run_check; then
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
      reasons+=("macOS target needs a macOS SDK and toolchain and cannot be built on $host_target")
      ;;
    *-pc-windows-msvc)
      reasons+=("Windows MSVC target needs a Windows/MSVC toolchain and cannot be built on $host_target")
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

cmd_build() {
  if (($# != 0)); then
    die "build takes no arguments"
  fi
  local status
  status=$(git status --porcelain)
  if [[ -n "$status" ]]; then
    die "build requires a clean checkout of the exact commit; working tree is not clean"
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

  local archives=() archive_hashes=() built_targets=() archive_sizes=()
  local archive_names=() archive_paths=() archive_digests=()

  for target in "${build_targets[@]}"; do
    local archive_name="deliver-$tag-$target"
    local first_exe="" first_hash=""
    local run target_dir flags exe hash
    for run in 1 2; do
      target_dir="$repo_root/$work_root/target-$run-$target"
      flags="--remap-path-prefix=$repo_root=/src/deliver --remap-path-prefix=$HOME=/src/cargo"
      case "$target" in
        *musl) flags="$flags -C linker=musl-gcc" ;;
        *msvc) flags="$flags -C target-feature=+crt-static" ;;
      esac
      echo "release.sh: building $target (run $run/2) with toolchain $toolchain"
      echo "release.sh: RUSTFLAGS=\"$flags\" DELIVER_RELEASE_CANARY=DELIVER_RELEASE_CANARY cargo +$toolchain build --release --locked -p deliver-cli --target $target"
      if ! CARGO_TARGET_DIR="$target_dir" RUSTFLAGS="$flags" DELIVER_RELEASE_CANARY=DELIVER_RELEASE_CANARY \
        TMPDIR="$repo_root/$work_root/scratch" \
        cargo +"$toolchain" build --release --locked -p deliver-cli --target "$target"; then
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
    echo "release.sh: reproducible $target: sha256 $first_hash"
    cp "$first_exe" "$stage_dir/$archive_name"
    chmod 0755 "$stage_dir/$archive_name"
    built_targets+=("$target")
    archive_names+=("$archive_name")
    archive_paths+=("$stage_dir/$archive_name")
    archive_digests+=("$first_hash")
    archive_sizes+=("$(stat -c %s "$stage_dir/$archive_name")")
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
      printf '    {"name": "%s", "sha256": "%s", "size": %s}' "${archive_names[$i]}" "${archive_digests[$i]}" "${archive_sizes[$i]}"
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

state_field() {
  local path=$1 field=$2
  node -e '
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = data[process.argv[2]];
    process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
  ' "$path" "$field"
}

verify_build_state_for() {
  local version=$1 expected_sha=$2 expected_tree=$3 context=$4
  local state_path="dist-release/$version/.build.json"
  if [[ ! -f "$state_path" ]]; then
    die "$context: missing $state_path; run release.sh build first"
  fi
  local build_version build_sha build_tree
  build_version=$(state_field "$state_path" version)
  build_sha=$(state_field "$state_path" sha)
  build_tree=$(state_field "$state_path" tree)
  if [[ "$build_version" != "$version" ]]; then
    die "$context: build state version $build_version does not match $version; run release.sh build again"
  fi
  if [[ "$build_sha" != "$expected_sha" ]]; then
    die "$context: tree moved since build (built $build_sha, now $expected_sha); run release.sh build again"
  fi
  if [[ "$build_tree" != "$expected_tree" ]]; then
    die "$context: tree moved since build (built tree $build_tree, now $expected_tree); run release.sh build again"
  fi
  if [[ ! -f "dist-release/$version/SHA256SUMS.txt" ]]; then
    die "$context: missing dist-release/$version/SHA256SUMS.txt; run release.sh build again"
  fi
  if ! (cd "dist-release/$version" && sha256sum -c --quiet SHA256SUMS.txt); then
    die "$context: dist-release/$version files do not match SHA256SUMS.txt; run release.sh build again"
  fi
}

cmd_tag() {
  local version="" confirm=0 arg
  for arg in "$@"; do
    case "$arg" in
      --confirm) confirm=1 ;;
      -*) die "unknown tag option: $arg" ;;
      *)
        if [[ -n "$version" ]]; then die "tag takes one version"; fi
        version=$arg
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
  if git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
    die "tag $tag already exists"
  fi
  if git remote get-url origin >/dev/null 2>&1; then
    local remote_tag
    remote_tag=$(git ls-remote --tags origin "refs/tags/$tag" 2>/dev/null || true)
    if [[ -n "$remote_tag" ]]; then
      die "tag $tag already exists on origin"
    fi
  fi
  echo "release.sh: running check before tagging $tag"
  if ! run_check; then
    die "check is not green; refusing to tag $tag"
  fi
  local head tree
  head=$(git rev-parse HEAD)
  tree=$(git rev-parse 'HEAD^{tree}')
  verify_build_state_for "$version" "$head" "$tree" "tag $tag"
  git tag -a "$tag" -m "Release $tag" "$head"
  if ! git push origin "refs/tags/$tag"; then
    die "pushing tag $tag to origin failed; the local tag was left in place"
  fi
  echo "release.sh: tagged $tag at $head and pushed only that tag"
}

cmd_publish() {
  local version="" confirm=0 arg
  for arg in "$@"; do
    case "$arg" in
      --confirm) confirm=1 ;;
      -*) die "unknown publish option: $arg" ;;
      *)
        if [[ -n "$version" ]]; then die "publish takes one version"; fi
        version=$arg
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
  local tag_commit tag_tree
  if ! tag_commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}"); then
    die "tag $tag does not exist locally; run release.sh tag $tag --confirm first"
  fi
  tag_tree=$(git rev-parse "$tag_commit^{tree}")
  verify_build_state_for "$version" "$tag_commit" "$tag_tree" "publish $tag"

  local gh_cmd="${GH:-gh}"
  if ! command -v "$gh_cmd" >/dev/null 2>&1 && [[ ! -x "$gh_cmd" ]]; then
    die "gh command '$gh_cmd' was not found; set GH to the right gh executable"
  fi
  local assets=()
  local file
  shopt -s nullglob
  for file in "dist-release/$version"/*; do
    if [[ -f "$file" ]]; then
      assets+=("$file")
    fi
  done
  shopt -u nullglob
  if ((${#assets[@]} == 0)); then
    die "no release files under dist-release/$version; run release.sh build first"
  fi

  local notes_file="dist-release/.notes-$version-$$.md"
  cleanup_dirs+=("$repo_root/$notes_file")
  RELEASE_VERSION="$version" RELEASE_STATE="dist-release/$version/.build.json" node --input-type=module > "$notes_file" <<'NODE'
import {readFileSync} from 'node:fs';
const version = process.env.RELEASE_VERSION;
const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');
const prefix = `## [${version}]`;
const start = lines.findIndex(line => line === prefix || line.startsWith(prefix + ' ') || line.startsWith(prefix + '\t'));
if (start < 0) throw Error(`CHANGELOG.md has no section for ${version}`);
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^## \[/.test(lines[i])) { end = i; break; }
}
const content = lines.slice(start + 1, end).join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
const state = JSON.parse(readFileSync(process.env.RELEASE_STATE, 'utf8'));
const built = Array.isArray(state.built) ? state.built : [];
const skipped = Array.isArray(state.skipped) ? state.skipped.map(item => item.target) : [];
const output = [
  content,
  '',
  '## Release files',
  '',
  `Built locally: ${built.length ? built.join(', ') : 'none'}.`,
  `Targets not built locally are installed from source: ${skipped.length ? skipped.join(', ') : 'none'}.`,
];
process.stdout.write(output.join('\n') + '\n');
NODE

  local gh_args=(release create "$tag")
  gh_args+=("${assets[@]}")
  gh_args+=(--title "$tag" --notes-file "$notes_file" --verify-tag)
  if [[ "$version" == *-* ]]; then
    gh_args+=(--prerelease)
  fi
  echo "release.sh: publishing $tag with $gh_cmd (${#assets[@]} files)"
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
