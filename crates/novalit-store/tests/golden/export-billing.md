# Report: Billing

## Spec: Invoice export, version 1

Spec number SPEC-001. Approved.

Invoices can be exported as a file.

- Export is complete (requirement number REQ-001)
  Every invoice is in the file.
  - Automatic test: All rows are exported (check number AC-001)
  - Quality score: The file is easy to read (check number AC-002)
    Needs a score above 0.9.
    Borderline from 0.8 to 0.9.

## Tasks and their check results

- Export invoices as a file: Completed (task number TASK-001)
  Follows “Invoice export”, version 1.
  Checks it has to pass: AC-001, AC-002
  Address of the file: billing://artifacts/invoice-export.txt
  Fingerprint of the file: c21d48ab226a5992eec1e78ce0be68f5c3e20d622fe79c70d9aa116a6f693a88
  - All rows are exported: Failed. No longer counts: the file changed (result number ATT-001)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - All rows are exported: Passed (result number ATT-002)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7
  - The file is easy to read: Passed, score 0.95 of 1 (result number ATT-003)
    Light (SHA-256): c16c34cf709a6c6e68acf29a0427fef7c5f1a9a0e6d7170113b335c54826e1a7

## Receipts

- Export invoices as a file: Approved automatically (receipt number GRT-001)
  Issued: 2026-12-19T14:05:00.000Z
  Code of this receipt: dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd
