# Make a release

This page is for the maintainer. To install a release, read [install](install.md).
Tagging and publishing are the owner's explicit decision and must run
only on their word.

There are two ways. The [release workflow](../.github/workflows/release.yml) is the
preferred one when GitHub Actions works. When it does not, use `release.sh` from a
full checkout.

## The files

The five official targets are in `ci/package.mjs`: `x86_64-unknown-linux-musl`,
`aarch64-unknown-linux-musl`, `aarch64-apple-darwin`, `x86_64-apple-darwin` and
`x86_64-pc-windows-msvc`. Each binary is published as `deliver-<tag>-<target>`, for
example `deliver-v0.1.0-beta.1-x86_64-unknown-linux-musl`, next to `SHA256SUMS.txt`.

## Release with `release.sh`

You need the Rust toolchain from `rust-toolchain.toml`, Node.js,
`npm --prefix ui ci --ignore-scripts`, and the Playwright browser
(`npx --prefix ui playwright install chromium`).

```sh
bash release.sh prepare 0.1.0-beta.2
git push -u origin release/v0.1.0-beta.2
# open a pull request, review it, and merge it into main
git switch main
git pull --ff-only
bash release.sh check
bash release.sh build
bash release.sh tag 0.1.0-beta.2 --confirm
bash release.sh publish 0.1.0-beta.2 --confirm
```

### `prepare`

It works on a new `release/v<version>` branch and never commits to `main`. It
changes the version in `Cargo.toml`, `Cargo.lock`, `ui/package.json`,
`ui/package-lock.json` and `CHANGELOG.md`. The Unreleased text of the changelog moves
under an exact `## [<version>]` heading, without a date.

### `check`

It runs cargo fmt, clippy, the tests, the web UI gate, the node tests, a fresh
build of the UI to compare, a scan of the history for secrets, and any dedicated
scanner in `ci/`. Each step is printed as `ok` or `FAILED`.

### `build`

It builds twice from a clean checkout, with the same flags and path remapping as
the workflow, and writes the files and `SHA256SUMS.txt` to the ignored folder
`dist-release/<version>/`. It builds only what this machine can really build, and
lists every other target as skipped with the reason.

On Linux x86_64 without `musl-gcc` it builds the musl file in a pinned Docker
container, if Docker works. It also builds for the machine itself. On Linux x86_64
that is a glibc build, not one of the five official targets. The oldest glibc that
it needs is read from the binary and saved in `.build.json`.

The release notes say in plain words which file is a local build for Linux x86_64 with glibc,
which official targets were not built, and that other systems install from source
with `install.sh --from-source`.

### `tag`

It refuses without `--confirm` or a green `check`. It also refuses if the tag
already exists here or on origin, if the tree moved since `build`, or if the push
address of origin is not the fetch address. It pushes only the annotated tag, with
`--no-follow-tags`.

### `publish`

- It refuses without `--confirm` or a green `check`, if the tag here and on origin
  point at different commits, or if the tag is not on main.
- It compares files, hashes and labels with `.build.json` before and after the
  check, and refuses extra files in `dist-release/<version>/`.
- It reads the changelog and the notes from the tag, not from the working copy.
- It passes `--repo github.com/<owner>/<repo>`, taken from the origin remote, and
  uses the program in `GH` (default `gh`).
- It marks a beta or rc as a pre-release, and adds a beta warning and the steps to
  check the checksum to the notes.

For a finished version such as `0.2.0`, `prepare` and `tag` need a beta or rc tag of
that version on origin. `publish` then marks it as latest, with a reminder to back
up the database in place of the beta warning.

## Tell people

Drafts for posts and for the GitHub page are in [launch](launch/README.md).

## Test the release script

`tests/release/run.sh` refuses to run when `GH` points outside its scratch folder. If
you export `GH`, run `env -u GH bash tests/release/run.sh`.
