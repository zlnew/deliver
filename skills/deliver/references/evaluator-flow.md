# Evaluator flow

You check work that somebody else submitted and record what you saw. Deliver decides from your receipts.

Your own name in `--actor` is right for your own actions, such as attest. A new submission clears every result.

## 1. Read what is pinned

```sh
deliver task show TASK-001 --json
deliver spec show SPEC-001 --rev 1 --json
```

Read the pinned revision and the artifact hash. Check that the task is OPEN with work and does not need new work.

## 2. Check that you have the same bytes

```sh
sha256sum report.md | cut -d ' ' -f 1
```

This value must equal `data.artifact_hash`. If it does not, stop and tell the worker. Do not record a result, and do not copy the hash from the task to make the command work.

## 3. Run the check

Run what the criterion says, on this file, now. Keep the output in a file or a link that others can open. Deliver runs nothing itself, and it ignores `rule_json` apart from storing it.

```sh
grep -c "Report" report.md > check.log
```

## 4. Record the result

```sh
deliver attest TASK-001 --criterion AC-001 \
  --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" \
  --status PASS \
  --summary "grep found the title" \
  --evidence-uri check.log \
  --attestor evaluator-1 \
  --actor evaluator-1 \
  --idempotency-key task-001-ac-001-1 --json
```
Record PASS or FAIL for each PROOF check. A later result replaces the earlier one. Only a person decides a HUMAN check. Read the task again after the last result.
