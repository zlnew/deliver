# Deliver

Deliver is a local-first gate for agent work. It asks whether the evidence for
a particular revision meets the approved acceptance criteria. External runners
execute tests and evaluations; Deliver records the results and human decisions.
For example, a passing test for one revision is not proof for a changed revision.

## Status: first public beta (source-only)

**v0.1.0-beta.1 is the first public beta, published as source only. There are
no prebuilt binaries; build from source as shown below.** This is a beta:
interfaces and data migrations are experimental and may change without notice.
Use disposable projects or verified backups; do not rely on stability or
production support.

## Install

`install.sh` installs Deliver for your own user on Linux or macOS (x86_64 and
arm64). Run it from a checkout of this repository. First look at the plan,
which writes nothing:

```sh
./install.sh --dry-run
```

Then choose where the binary comes from. No release files are published for
this beta, so build it here (this needs Rust and a C toolchain, and writes to
`target/` in this checkout):

```sh
./install.sh --from-source
```

If you have a release file, put it in one folder with its `SHA256SUMS.txt`.
The script checks the file and stops if the checksum is wrong:

```sh
./install.sh --archive <file> --checksums SHA256SUMS.txt
```

To check it yourself first, run
`sha256sum --check --ignore-missing SHA256SUMS.txt` in that folder (on macOS
`shasum -a 256 --check --ignore-missing SHA256SUMS.txt`). A checksum finds a
damaged or changed file. It does not prove who made it.

Without either option the script downloads the release of this checkout and
checks it in the same way. On Linux it takes the musl file, which does not need
glibc. If the release has only the gnu file, it takes that one and says so;
it needs a Linux with glibc.

What the script does:

- It puts the binary in `~/.local/bin/deliver` and creates the database if
  there is none. It never opens or replaces an existing database.
- It copies the [agent skill](skills/deliver/SKILL.md) to
  `~/.agents/skills/deliver` and links it into each tool that has a config
  folder: Claude Code, Codex, pi, opencode and Antigravity. Use `--targets` or
  `--all` to choose, and `--copy` for copies instead of links.
- It prints the MCP setting for each tool. You add it yourself; the script
  never changes the settings of a tool.
- With `--service` it writes a systemd user unit and a token file (Linux). It
  does not start the server, but prints the command that does.
- It keeps anything of yours that is different and says so. With `--force` it
  moves the old one to `~/.deliver-backup` and then replaces it.
- It writes only in your home folder and in the folder that you choose with
  `--prefix`. It follows links to check this. The one exception is
  `--from-source`, which builds in `target/` of this checkout.

Before you replace an older binary, stop the server and
[back up the database](skills/deliver/references/setup-and-operations.md#back-up-and-restore).
`./install.sh --help` lists all options. The sources for the folders and
formats are in the [install notes](docs/install-notes.md).

## Build and test from source

From the repository root, use Rust 1.88 or newer with Cargo, a C toolchain for
bundled SQLite, and Node.js 22 or newer to rebuild the web UI or run the
repository checks. The web UI build output in `ui/dist` is committed to the
repository and embedded by the server at compile time, so building the CLI
does not require running the UI build first. How to work on the web UI:
[ui/README.md](ui/README.md).

```sh
cargo build --locked -p deliver-cli
```

This compiles the `deliver` binary to `target/debug/deliver`.

The current [CI definition](.github/workflows/ci.yml) runs Rust builds on
Ubuntu. The workflows in `.github/workflows` have never run remotely, so CI
is unverified there. This is not a release support matrix.

```sh
cargo build --locked --workspace
cargo test --locked --workspace
node --test ci/*.test.mjs
node ci/trace.mjs
bash tests/install/run.sh
```

## Quick start

From the repository root, after building:

```sh
./target/debug/deliver --version
export DELIVER_DB="./deliver-example.db"
./target/debug/deliver init
./target/debug/deliver doctor
./target/debug/deliver project create example --name "Example"
./target/debug/deliver project list
```

- `--version` prints `deliver 0.1.0-beta.1`.
- `init` creates or migrates the SQLite database and prints `Initialized`
  followed by the database path. It is idempotent: running it again migrates
  to the current schema rather than failing.
- `doctor` prints the schema version, the SQLite `quick_check` result
  (`ok` for a healthy database), the grant-chain check, and the webhook
  outbox counts.
- `project create` prints the new project's id, slug and name; `project list`
  then prints the slug (`example`) on its own line.
- Setting `DELIVER_DB` (or passing `--db <path>`) instead of the default
  location keeps the example database in a file you can delete afterwards.

### Serve the API and web review flow

```sh
./target/debug/deliver serve
```

This prints `listening on http://127.0.0.1:7420` on stderr and serves until
you stop it. The default bind is loopback only (`127.0.0.1:7420`). While it
runs, open <http://127.0.0.1:7420/> in a browser for the embedded web review
flow, and check liveness from another terminal with:

```sh
curl http://127.0.0.1:7420/api/v1/health
```

That prints a JSON envelope whose data is `{"ok": true}`. A non-loopback
`--bind` address is refused unless a token is set with `--token` (or the
`DELIVER_TOKEN` environment variable); commands then pass the same token
with `--server`:

```sh
./target/debug/deliver --token <token> serve --bind <address>
./target/debug/deliver --server http://127.0.0.1:7420 --token <token> project list
```

With a token configured on the loopback bind above, API requests without it
are rejected as unauthorized; the public shell and the health probe above do
not need one.

### Behind Tailscale serve (or another TLS proxy)

Keep Deliver on loopback and have the trusted TLS proxy preserve the client's
`Host`. With `deliver` on your PATH, run these in separate terminals:

```sh
deliver --token <token> serve --public-host example-host.tailnet.ts.net
tailscale serve --bg --https=443 http://127.0.0.1:7420
```

Use the exact public Host: omit the port for HTTPS on 443, or include it
for a non-default port (for example, `example-host.tailnet.ts.net:8443`).
Both `serve` and `mcp http` accept repeated `--public-host` flags or a
comma-separated `DELIVER_PUBLIC_HOST` list. If you supply any `--public-host` flag,
Deliver ignores `DELIVER_PUBLIC_HOST`. Empty or malformed entries and entries
starting with `-` are rejected. A non-empty token is required even on loopback.
Browser origins must match the public HTTPS address; forwarded headers never
grant access.

### MCP entrypoints

```sh
./target/debug/deliver mcp stdio
./target/debug/deliver mcp http
```

- `mcp stdio` serves the Model Context Protocol over stdin and stdout for a
  local MCP client; stdout is reserved for protocol messages, so configure
  the client to run this command. Passing `--project <slug>` restricts it to
  that project.
- `mcp http` prints `listening on http://127.0.0.1:7421` and serves `/mcp`
  over Streamable HTTP on loopback by default, under the same bind and
  token rule as `serve`.

## Release

The preferred release path is the [release workflow](.github/workflows/release.yml)
when GitHub Actions works. It builds the five official targets listed in
`ci/package.mjs`: `x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`,
`aarch64-apple-darwin`, `x86_64-apple-darwin` and `x86_64-pc-windows-msvc`.
Each binary is published as `deliver-<tag>-<target>` (for example
`deliver-v0.1.0-beta.1-x86_64-unknown-linux-musl`) next to `SHA256SUMS.txt`.

When Actions is unavailable, use `release.sh` from a full checkout.
Prerequisites: the pinned Rust toolchain from `rust-toolchain.toml`, Node.js,
`npm --prefix ui ci --ignore-scripts`, and the Playwright browser
(`npx --prefix ui playwright install chromium`). Keep a private settings JSON
with the 14 policy fields required by `ci/public-audit.mjs` outside the
checkout, and pass it with `--settings <file>` or the `RELEASE_SETTINGS`
environment variable; see `ci/public-audit.md` (Independent settings evidence)
for the fields. Tagging and publishing are the owner's explicit decision and
must run only on their word.

```sh
bash release.sh prepare 0.1.0-beta.2 --settings ../settings.json
git push -u origin release/v0.1.0-beta.2
# open a pull request, review it, and merge it into main
git switch main
git pull --ff-only
bash release.sh check --settings ../settings.json
bash release.sh build
bash release.sh tag 0.1.0-beta.2 --confirm --settings ../settings.json
bash release.sh publish 0.1.0-beta.2 --confirm --settings ../settings.json
```

`check` runs cargo fmt, clippy, tests, the web UI gate, node tests, the fresh
UI dist comparison, trace, `ci/public-audit.mjs --settings <file>`, and a
history secret scan through `ci/public-audit.mjs --history --json` plus any
dedicated scanner in `ci/`. Each step is printed as `ok` or `FAILED`; missing
settings fail the public-audit step with a clear message.
`prepare` bumps the version in `Cargo.toml`, `Cargo.lock`, `ui/package.json`,
`ui/package-lock.json` and `CHANGELOG.md` on a new `release/v<version>` branch,
moves the Unreleased changelog text under an exact `## [<version>]` heading
(no date), and never commits to `main`. `build` builds from a clean checkout with the
same release flags and path remapping as the workflow, twice, and writes
reproducible archives plus `SHA256SUMS.txt` under the ignored
`dist-release/<version>/` directory using the archive names from
`ci/release.mjs`; it builds only targets this machine can really build and
lists every other target as skipped with the reason (never faked).

On a machine without musl tools or macOS/Windows toolchains, `build` also
builds the local host target as a labelled local build. On Linux x86_64 this
is a dynamic glibc build, not one of the five official targets; the minimum
glibc version it requires is read from the binary (for example with
`objdump -T`) and stored in `.build.json`. The release notes say in plain
words that this is a local build for Linux x86_64 with glibc, that the
five official targets were not built locally, and that other systems install
from source with `install.sh --from-source`. `tag` and `publish` refuse without
`--confirm`; `tag` requires a green `check`, refuses if the tag exists on the
local or origin repository or if the tree moved since `build`, and pushes only
the annotated tag with `--no-follow-tags`, refusing if the origin push URL
differs from the fetch URL. `publish` requires a green `check`, verifies the
files, hashes and labels against `.build.json` before and after the check,
refuses extra files in `dist-release/<version>/`, reads the changelog and
notes from the tag rather than the working copy, refuses when local and origin
tags point at different commits or the tag is not on main, passes
`--repo github.com/<owner>/<repo>` derived from the origin remote, uses `GH`
(default `gh`), marks pre-release versions as pre-releases, and adds the beta
warning and checksum verification steps to the notes. `tests/release/run.sh`
refuses to run when `GH` points outside its scratch folder; run
`env -u GH bash tests/release/run.sh` if you export `GH`.

## Known limits of this beta

- The GitHub Actions workflows in `.github/workflows` have never run
  remotely; CI there is unverified.
- The release workflow is staged but unexercised; `release.sh` is the
  supported local path when Actions is unavailable, and no binaries are
  published for this beta. A local glibc build is labelled as such and is not
  one of the five official static or system-linked release targets.
- The human screen-reader walkthrough (AC-DLV-026) has not been performed.
- The first external agent evaluation baseline (E01-E15) has not been
  performed.
- Only locally built Linux binaries have been exercised; Windows, macOS and
  musl builds are unverified, and there is no published support matrix.
- Trust-on-submit: a matching digest cannot prove that a runner reported
  truthfully. Deliver records external results; it does not verify them.

## Project guide

- [Design traceability](docs/trace.md) explains what the checks cover.
- [Contributing](CONTRIBUTING.md) and [conduct](CODE_OF_CONDUCT.md) cover participation.
- [Security policy](SECURITY.md) explains the trust boundary and private reports.
- [Changelog](CHANGELOG.md) lists changes under development.

## License

Choose either license: [MIT OR Apache-2.0](LICENSE).
See [third-party notices](THIRD_PARTY_NOTICES.md) for separate terms.
