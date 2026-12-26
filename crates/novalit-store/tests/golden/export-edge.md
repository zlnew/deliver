# Report: Edge cases

## Spec: Import, version 2

Spec number SPEC-001. Draft.

## Spec: Rules, version 2

Spec number SPEC-002. Draft.

Keep it simple.

## Tasks and their check results

- Load: Completed (task number TASK-001)
  Follows “Import”, version 1.
  Checks it has to pass: AC-001
  Address of the file: billing://artifacts/load.txt
  Fingerprint of the file: eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
  - Import works: Failed. No longer counts: the file changed (result number ATT-001)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - Import works: Passed. No longer counts: the check ran again (result number ATT-002)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - Import works: Passed (result number ATT-003)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
- Check: Open (task number TASK-002)
  Follows “Import”, version 1.
  Checks it has to pass: AC-001
- Publish: Open (task number TASK-003)
  Follows “Import”, version 1.
  Checks it has to pass: AC-001
  Starts after: Load (task number TASK-001), Check (task number TASK-002)

## Receipts

- Load: Approved automatically (receipt number GRT-001)
  Issued: 2026-12-19T14:05:00.000Z
  Code of this receipt: ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff
