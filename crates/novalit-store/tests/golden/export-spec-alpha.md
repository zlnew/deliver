# Report: One

## Spec: Alpha, version 1

Spec number SPEC-001. Approved.

Alpha intent.

- Alpha req (requirement number REQ-001)
  Alpha body.
  - Automatic test: alpha spec gate (check number AC-001)
  - Automatic test: alpha test gate (check number AC-002)
  - Sign-off by a person: alpha quality (check number AC-003)

## Tasks and their check results

- Alpha build: Completed (task number TASK-001)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-001, AC-002
  Address of the file: urn:build:alpha
  Fingerprint of the file: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  - alpha spec gate: Passed (result number ATT-001)
  - alpha test gate: Passed (result number ATT-002)
- Alpha review: Needs review (task number TASK-002)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-001, AC-002, AC-003
  Address of the file: urn:build:review
  Fingerprint of the file: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  - alpha spec gate: Passed. No longer counts: the check ran again (result number ATT-003)
  - alpha spec gate: Passed (result number ATT-004)
  - alpha test gate: Passed (result number ATT-005)
- Alpha followup: Open (task number TASK-003)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-002

## Receipts

- Alpha build: Approved automatically (receipt number GRT-001)
  Issued: 1970-01-01T00:00:00.000Z
  Code of this receipt: <hash>
