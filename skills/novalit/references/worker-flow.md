# Worker flow

Your own name in `--actor` is right for what you do yourself, such as submit.

## 1. Read the task and its spec

```sh
novalit task show TASK-001 --actor worker-1 --json
novalit spec show SPEC-001 --rev 1 --json
```

Use the pinned revision. If something is unclear, ask: `novalit task ask TASK-001 --question "Include refunds?" --actor worker-1 --json`. The question waits on the owner's list, and the task cannot finish until they answer. Read the answer in `questions` of `task show`. You can go on with the parts that are clear.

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
novalit task submit TASK-001 \
  --artifact-uri report.md \
  --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" \
  --note "Report with totals per month" \
  --actor worker-1 \
  --idempotency-key task-001-submit-1 --json
```

## 4. Wait for the gate

```sh
novalit task show TASK-001 --actor worker-1 --json
```

Read `checks`. A new submission clears every result. A failed or missing check leaves the task OPEN. An open question does too. When all pass, expect DELIVERED or a request for human approval.

## When a person asks for changes

The task is `OPEN` again. Anyone can submit the next version. The request is the `comment` on the resolved item:

```sh
novalit attention list --status RESOLVED --json
novalit attention show ATN-001 --json
```

Read the comment. When `needs_new_work` is true, submit again before sending results.
