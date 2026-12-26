# Evaluator flow

You check work that somebody else submitted and record what you saw. NovaLit decides from your receipts.

Your own name in `--actor` is right for your own actions, such as attest. A new submission starts with no current results. The old copies stay in the history.

## 1. Read what is pinned

```sh
novalit task show TASK-001 --json
novalit spec show SPEC-001 --rev 1 --json
```

Read the pinned revision and the artifact hash. Check that the task is OPEN with work and does not need new work.

## 2. Check that you have the same bytes

```sh
sha256sum report.md | cut -d ' ' -f 1
```

This value must equal `data.artifact_hash`. If it does not, stop and tell the worker. Do not record a result, and do not copy the hash from the task to make the command work.

## 3. Run the check

Run what the criterion says, on this file, now. Keep the output in a file: it is the light of your result, and a PASS needs it. A screenshot works too. A link alone gives no light. Look for secrets before you send it, because nobody can take the copy out later.

```sh
grep -c "Report" report.md > check.log
```

## 4. Record the result

```sh
novalit attest TASK-001 --criterion AC-001 \
  --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" \
  --status PASS --light check.log \
  --summary "grep found the title" \
  --evidence-uri check.log \
  --attestor evaluator-1 \
  --actor evaluator-1 \
  --idempotency-key task-001-ac-001-1 --json
```

Record PASS or FAIL for each PROOF check. A FAIL can come without light, but with it the worker can see why. A later result replaces the earlier one. Only a person decides a HUMAN check. Read the task again after the last result.
