# Evaluator flow

You check work that somebody else submitted and record what you saw. Deliver decides from your receipts.

A receipt belongs to one criterion and one artifact hash. If the worker submits other bytes, Deliver voids the old receipts, because a pass for one version proves nothing about the next.

## 1. Read what is pinned

```sh
deliver task show TASK-001 --json
deliver spec show SPEC-001 --rev 1 --json
```

Use `spec_key` and `rev` from the task. Note `data.artifact_hash`, `data.artifact_uri` and `data.criteria`. The task must be `SUBMITTED` or `EVALUATING`.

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

Your own name in `--actor` is right for your own actions, such as attest.

| Criterion kind | `--status` | `--score` |
|---|---|---|
| `SPEC`, `DETERMINISTIC` | `PASS` or `FAIL` | Leave it out |
| `EVAL` | Must agree with the score | Required, 0 to 1 |
| `HUMAN` | Refused. A person signs it. | |

For `EVAL`, compare the score with `threshold` and `borderline_min` of the criterion:

| Score | With `borderline_min` | `borderline_min` is `null` |
|---|---|---|
| Above `threshold` | `PASS` | `PASS` |
| From `borderline_min` up to and including `threshold` | `BORDERLINE` | `FAIL` |
| Lower | `FAIL` | `FAIL` |

Example with threshold 0.8 and minimum 0.6: 0.81 passes, 0.8 is borderline, 0.59 fails. With threshold 0.8 and no minimum, 0.8 fails. A status that does not agree with the score is refused with `VALIDATION_ERROR` (exit 2), so without a minimum `BORDERLINE` is always refused.

Record a failure as a failure. Never round a score up, and never leave out a bad result.

In a flow, follow the assigned steps. Flags can ask the owner for approval and risk is a note.

What happens next without a flow:

- `FAIL` or `BORDERLINE`: the task goes to `NEEDS_ATTENTION` at once. No more receipts are accepted.
- `PASS`, but others are missing: the task is `EVALUATING`. Continue with the next criterion.
- All pass, risk low, no `HUMAN` criterion: Deliver delivers the task and writes a grant.
- All pass, but the risk is higher or a person must sign: `NEEDS_ATTENTION`.

A second receipt for the same criterion replaces the first. Do this only after you ran the check again.

## 5. Close the evaluation

A task that has only `HUMAN` criteria gets no receipts, so nothing moves it. Ask Deliver to decide:

```sh
deliver task evaluate TASK-001 --json
```

Do not run this while checks are still going: missing receipts then count as `MISSING_EVIDENCE` and the task goes to a person.

Read the receipts of a task with `deliver attest list TASK-001 --json`. Add `--include-voided` to see the old ones and why they were voided.
