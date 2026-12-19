# Design traceability

TASK-003 supports REQ-DLV-007 / AC-DLV-007 and REQ-DLV-027 / AC-DLV-027.
`ci/trace.json` records the approved design pack revision and SHA-256 pins
for the external engineering specification and task plan. Review the pins
against those originals when updating the contract.

- Requirements pair each design REQ with one AC, kind and short intent.
- Tasks record phase, scope, risk, delivery mode, predecessor keys,
  REQ/AC links and named proofs. AUTO requires low risk.
- A task without behavior links needs a reviewed exception with task key,
  rationale and reviewer. Exceptions cannot waive overall coverage.
- Proofs are planned or available. Availability is not a test result,
  artifact approval or authorization to publish.

From the repository root:

```sh
node --test ci/trace.test.mjs
node ci/trace.mjs [--release] [--file <ledger.json>]
```

The default PR check rejects invalid mappings, dependencies and metadata.
It reports missing suites without failing a valid plan. **`--release` is the
blocking gate**: any planned proof fails it, including integration, EDD,
performance, accessibility and release-build checks. Use `--file` to check
an alternate ledger. Reviewers still check the diff for unlisted behavior.
