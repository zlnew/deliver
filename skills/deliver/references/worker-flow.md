# Worker flow

Your own name in `--actor` is right for what you do yourself, such as submit.

## 1. Read the task and its spec

```sh
deliver task show TASK-001 --actor worker-1 --json
deliver spec show SPEC-001 --rev 1 --json
```

Use the pinned revision. If anything is unclear, ask the owner before working.

## 2. Do the work and hash the file

Do the work in your own files. Then hash the final bytes:

```sh
sha256sum report.md | cut -d ' ' -f 1
```

If `sha256sum` is missing, `shasum -a 256` prints the same value. Any later change, even one space, gives a new hash.

If the result is more than one file, submit one file that stands for all of them, for example an archive or a list of file hashes.

## 3. Submit

Compute the hash in the same command, so it cannot be out of date:

```sh
deliver task submit TASK-001 \
  --artifact-uri report.md \
  --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" \
  --note "Report with totals per month" \
  --actor worker-1 \
  --idempotency-key task-001-submit-1 --json
```

## 4. Wait for the gate

```sh
deliver task show TASK-001 --actor worker-1 --json
```

Read `checks`. A new submission clears every result. A failed or missing check leaves the task OPEN. When all pass, expect DELIVERED or a request for human approval.

## When a person asks for changes

The task is `OPEN` again. Anyone can submit the next version. The request is the `comment` on the resolved item:

```sh
deliver attention list --status RESOLVED --json
deliver attention show ATN-001 --json
```

Read the comment. When `needs_new_work` is true, submit again before sending results.
