# Deliver

Deliver is a local-first gate for agent work. It asks whether the evidence for
a particular revision meets the approved acceptance criteria. External runners
execute tests and evaluations; Deliver records the results and human decisions.
For example, a passing test for one revision is not proof for a changed revision.

**Private, pre-beta source.** The core and SQLite store are under development.
The full CLI, daemon and web review flow are not ready for use. Interfaces and
data migrations are experimental. Use disposable projects or verified backups;
do not rely on stability or production support. In v1, trust-on-submit means
that a matching digest cannot prove that a runner reported truthfully.

## Build and test from source

From the repository root, use Rust 1.88 or newer with Cargo, a C toolchain for
bundled SQLite, and Node.js 22 or newer for repository checks. The current
[CI definition](.github/workflows/ci.yml) runs Rust builds on Ubuntu.
This is not a release support matrix.

```sh
cargo build --locked --workspace
cargo test --locked --workspace
node --test ci/*.test.mjs
node ci/trace.mjs
```

## Project guide

- [Design traceability](docs/trace.md) explains what the checks cover.
- [Contributing](CONTRIBUTING.md) and [conduct](CODE_OF_CONDUCT.md) cover participation.
- [Security policy](SECURITY.md) explains the trust boundary and private reports.
- [Changelog](CHANGELOG.md) lists changes under development.

## License

Choose either license: [MIT OR Apache-2.0](LICENSE).
See [third-party notices](THIRD_PARTY_NOTICES.md) for separate terms.
