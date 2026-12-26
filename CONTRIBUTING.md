# Contributing

External patches remain on hold pending human rights review. Read the
[code of conduct](CODE_OF_CONDUCT.md) and follow [build and test](#build-and-test).
Use disposable databases, synthetic examples and loopback test receivers.
Never commit secrets, personal data, local paths or raw logs. Report suspected
vulnerabilities through the [security policy](SECURITY.md), not a public issue.

## Build and test

You need Rust 1.88 or newer, a C compiler, and Node.js 22 or newer for the checks
and the web UI. `ui/dist` is committed and goes into the binary, so a build of the
CLI does not need a build of the UI.

```sh
cargo build --locked --workspace
cargo test --locked --workspace
node --test ci/*.test.mjs
bash tests/install/run.sh
```

The binary is `target/debug/novalit`. [CI](.github/workflows/ci.yml) builds on
Ubuntu; see the [runs](https://github.com/zlnew/novalit/actions) for one commit.

The examples in the [README](README.md) and in [first try](docs/first-try.md) are
tests: each `bash` block runs, and each line of a `text` block must be in the output.

## From requirement to evidence

1. **RDD:** Start with the task key, approved revision and linked REQ/AC pair. State scope, risk and rollback.
   If the intended behavior changes, revise the requirement before coding.
2. **TDD:** Write a criterion test or bug reproducer first. Record RED as the
   expected assertion failure, not a build failure. Implement the smallest
   fix, record GREEN and rerun focused and dependent checks after refactoring.
3. **EDD:** For agent-facing changes, record the external evaluation fingerprint,
   baseline, results and failures. Attach evidence hashes and identify remaining
   human checks. A planned check is not a passing result.

For a change of the web UI, rebuild and commit `ui/dist` too: see the shared
gate in [ui/README.md](ui/README.md).

Commit the change and tests together using `type(scope): summary`, for example
`docs(store): explain draft removal`. Complete the [PR checklist](.github/pull_request_template.md)
with exact commands and outcomes. For non-behavior changes, provide a reviewed
rationale and task-specific verification instead of claiming product coverage.
