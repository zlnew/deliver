# Contributing

External patches remain on hold pending human rights review. Read the
[code of conduct](CODE_OF_CONDUCT.md) and follow the [source setup](README.md).
Use disposable databases, synthetic examples and loopback test receivers.
Never commit secrets, personal data, local paths or raw logs. Report suspected
vulnerabilities through the [security policy](SECURITY.md), not a public issue.

## From requirement to evidence

1. **RDD:** Start with the task key, approved revision and linked REQ/AC pair
   in the [trace ledger](ci/trace.json). State scope, risk and rollback.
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
See [requirement traceability](ci/trace.json) for the checks linked to each task.
