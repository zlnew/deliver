# Report: One

## Spec: Alpha, version 1

Spec number SPEC-001. Approved.

Alpha intent.

- Alpha req (requirement number REQ-001)
  Alpha body.
  - Automatic test: alpha spec gate (check number AC-001)
  - Automatic test: alpha test gate (check number AC-002)
  - Sign-off by a person: alpha quality (check number AC-003)

## Spec: Beta, version 1

Spec number SPEC-002. Approved.

Beta intent.

- Beta req (requirement number REQ-002)
  Beta body.
  - Automatic test: beta test gate (check number AC-004)

## Tasks and their check results

- Alpha build: Completed (task number TASK-001)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-001, AC-002
  Address of the file: urn:build:alpha
  Fingerprint of the file: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  - alpha spec gate: Passed (result number ATT-001)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - alpha test gate: Passed (result number ATT-002)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
- Alpha review: Needs review (task number TASK-002)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-001, AC-002, AC-003
  Address of the file: urn:build:review
  Fingerprint of the file: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  - alpha spec gate: Passed. No longer counts: the check ran again (result number ATT-003)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - alpha spec gate: Passed (result number ATT-004)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - alpha test gate: Passed (result number ATT-005)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
- Alpha followup: Open (task number TASK-003)
  Follows “Alpha”, version 1.
  Checks it has to pass: AC-002
- Beta build: Completed (task number TASK-004)
  Follows “Beta”, version 1.
  Checks it has to pass: AC-004
  Address of the file: urn:build:gamma
  Fingerprint of the file: cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
  - beta test gate: Passed (result number ATT-006)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
- Beta followup: Open (task number TASK-005)
  Follows “Beta”, version 1.
  Checks it has to pass: AC-004

## Receipts

- Alpha build: Approved automatically (receipt number GRT-001)
  Issued: 1970-01-01T00:00:00.000Z
  Code of this receipt: <hash>
- Beta build: Approved automatically (receipt number GRT-002)
  Issued: 1970-01-01T00:00:00.000Z
  Code of this receipt: <hash>
