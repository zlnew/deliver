# Human decisions

These decisions belong to a person. Your part: show the facts, name the choices, wait, run what they chose.

Ask like this: "ATN-001: the report failed AC-001 (unit tests). You can ask for changes, reject it, cancel it, or override with a reason. Which one?" An answer such as "fine" to another question is not a decision. One decision covers one key, never the whole queue.

`--confirm` tells Deliver that a person agreed. Deliver cannot check that, so the promise is yours to keep. Without it you get `CONFIRM_REQUIRED` and nothing changes.

You run the command, so keep your own name in `--actor`. Write who decided, and why, in `--comment` or `--note`. A person who wants their own name in the history runs the command themselves.

## Contents

- [Read the queue](#read-the-queue)
- [Why an item is open](#why-an-item-is-open)
- [Approve a spec revision](#approve-a-spec-revision)
- [Decisions on an attention item](#decisions-on-an-attention-item)

## Read the queue

```sh
deliver attention list --status OPEN --json
deliver attention show ATN-001 --json
```

`attention show` has the reasons, the task and its receipts. Show the person the artifact address and hash, the failed or missing checks, and any comment.

## Why an item is open

| Reason | Meaning | Decisions that work |
|---|---|---|
| `LOW_RISK_REQUIRED` | All checks passed, but the risk is medium or high | Approve, revise, reject, cancel |
| `HUMAN_CRITERION` | A criterion needs a person | Approve, revise, reject, cancel |
| `EVAL_BORDERLINE` | A score is in the borderline range | Approve, revise, reject, cancel |
| `GATE_FAILED` | A check failed | Revise, reject, cancel, override |
| `MISSING_EVIDENCE` | A criterion has no receipt | Revise, reject, cancel, override |
| `STALE_EVIDENCE` | A receipt is for other bytes | Revise, reject, cancel, override |
| `AMBIGUITY_FLAGGED` | The worker says the spec is unclear | Revise with the answer, reject, cancel, override |
| `SPEC_DRIFT` | A newer spec revision was approved | Repin or cancel only |

An item can have several reasons. The strictest one counts. An override also needs a submitted artifact.

## Approve a spec revision

Approval freezes the revision. Every open task on an older revision of that spec goes to `NEEDS_ATTENTION` with `SPEC_DRIFT`, so tell the person which tasks are open first (`deliver task list --spec SPEC-001 --json`).

```sh
deliver spec show SPEC-001 --rev 1 --json
deliver spec approve SPEC-001 --rev 1 --note "Product owner agreed in review" --confirm --json
```

`data.drifted_tasks` lists the tasks that now need a decision.

## Decisions on an attention item

### APPROVE

The work is accepted as it is. Deliver writes a grant with mode `HUMAN_APPROVED`, and the task is `DELIVERED`.

```sh
deliver attention resolve ATN-001 --decision APPROVE --comment "Product owner checked the totals" --confirm --json
```

This is refused with `INVALID_TRANSITION` when a check failed or is missing or stale, when the spec is flagged as unclear, or after drift.

### APPROVE with an override

The person accepts the work although the evidence does not support it. Never suggest this as the easy way out. Say first which check is being ignored.

```sh
deliver attention resolve ATN-001 --decision APPROVE --override \
  --comment "Known failure in the old test, fix is planned" --confirm --json
```

The comment is required and must be the person's own reason. The grant has mode `HUMAN_OVERRIDE` for good. An override cannot get past `SPEC_DRIFT`.

### REQUEST_REVISION

The worker must change something. The task returns to `IN_PROGRESS` with the same worker, and the flag for an unclear spec is cleared. Write in the comment what must change; the worker reads it there.

```sh
deliver attention resolve ATN-001 --decision REQUEST_REVISION --comment "Add the totals per month" --confirm --json
```

This needs a task that somebody has claimed.

### REJECT

The work is refused and the task ends as `REJECTED`. It cannot be opened again; more work needs a new task.

```sh
deliver attention resolve ATN-001 --decision REJECT --comment "Out of scope" --confirm --json
```

### REPIN_SPEC

Only for `SPEC_DRIFT`: the task moves to the newest approved revision. Criteria have new keys there, so list them and let the person choose:

```sh
deliver ac list --spec SPEC-001 --rev 2 --json
deliver attention resolve ATN-001 --decision REPIN_SPEC --to-rev 2 --criteria AC-004 --confirm --json
```

The task starts again as `DRAFT`. Its claim, artifact and receipts are gone. Next come `task ready`, `dispatch` and `task claim`.

### CANCEL

Nobody needs the task any more. It ends as `CANCELED`.

```sh
deliver attention resolve ATN-001 --decision CANCEL --comment "Replaced by a newer plan" --confirm --json
```

Without an open attention item, use `deliver task cancel TASK-001 --reason "<why>" --confirm`.
