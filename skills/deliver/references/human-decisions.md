# Human decisions

These decisions belong to a person. Your part: show the facts, name the choices, wait, run what they chose.

Ask like this: "ATN-001: the report failed AC-001 (unit tests). You can ask for changes, reject it, cancel it, or override with a reason. Which one?" An answer such as "fine" to another question is not a decision. One decision covers one key, never the whole queue.

`--confirm` tells Deliver that a person agreed. Deliver cannot check that, so the promise is yours to keep. Without it you get `CONFIRM_REQUIRED` and nothing changes.

The owner decides and you only run the command, so the actor is the owner. The owner is the person who owns the project and made the decision. If somebody else asks you to approve or decide, do not record the owner's name; ask the owner.

For a human decision (approve, reject, request revision, repin, cancel or an override), record the owner's name in `--actor` only when the owner gave an explicit and current instruction to run exactly that decision. Quote that instruction in `--comment` or `--note`. Get the owner's name from the instruction itself or from the project's own instructions to agents (for example its README or AGENTS file), or what the owner told you. `DELIVER_ACTOR` and the login name do not identify the owner. If you do not know the owner's name, ask, and never guess or use your own name.

Never decide for the owner on your own, and never approve or override your own work. Never count your own work as approved on your own initiative. An old or general instruction is not permission for a new decision. When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction; the owner decided, not you. For your own actions, such as claim, submit or attest, your own name in `--actor` is right. In MCP, the same rule applies to `actor` and `"confirm": true`.

In the examples, `owner-1` and the text after `Owner said:` are placeholders; use the real name and the exact words the owner gave you, and never write a quote they did not say.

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

In a flow, risk is a note. Each flag with `ask` set to true opens a `FLAG_NOT_ALLOWED` reason. The owner sees its name, meaning and reasons. Approve normally if you agree, or request a revision, reject or cancel. Flags with `ask` set to false do not block approval.

For a flow, `TRIES_USED` means the tries for a step are used up. Request a revision to start again with fresh tries.

An item can have several reasons. The strictest one counts. An override also needs a submitted artifact.

## Approve a spec revision

Approval freezes the revision. Every open task on an older revision of that spec goes to `NEEDS_ATTENTION` with `SPEC_DRIFT`, so tell the person which tasks are open first (`deliver task list --spec SPEC-001 --json`).

```sh
deliver spec show SPEC-001 --rev 1 --json
deliver spec approve SPEC-001 --rev 1 --actor owner-1 \
  --note 'Owner said: "Approve SPEC-001 rev 1."' --confirm --json
```

`data.drifted_tasks` lists the tasks that now need a decision.

## Decisions on an attention item

### APPROVE

The work is accepted as it is. Deliver writes a grant with mode `HUMAN_APPROVED`, and the task is `DELIVERED`.

```sh
deliver attention resolve ATN-001 --decision APPROVE --actor owner-1 \
  --comment 'Owner said: "Approve ATN-001."' --confirm --json
```

This is refused with `INVALID_TRANSITION` when a check failed or is missing or stale, when the spec is flagged as unclear, or after drift.

### APPROVE with an override

The person accepts the work although the evidence does not support it. Never suggest this as the easy way out. Say first which check is being ignored.

```sh
deliver attention resolve ATN-001 --decision APPROVE --override --actor owner-1 \
  --comment 'Owner said: "Override ATN-001: the failed test is old, fix is planned."' --confirm --json
```

The comment is required and must be the person's own reason. The grant has mode `HUMAN_OVERRIDE` for good. An override cannot get past `SPEC_DRIFT`.

### REQUEST_REVISION

The worker must change something. The task returns to `IN_PROGRESS` with the same worker, and the flag for an unclear spec is cleared. Write in the comment what must change; the worker reads it there.

```sh
deliver attention resolve ATN-001 --decision REQUEST_REVISION --actor owner-1 \
  --comment 'Owner said: "Ask for changes on ATN-001: add the totals per month."' --confirm --json
```

This needs a task that somebody has claimed.

### REJECT

The work is refused and the task ends as `REJECTED`. It cannot be opened again; more work needs a new task.

```sh
deliver attention resolve ATN-001 --decision REJECT --actor owner-1 \
  --comment 'Owner said: "Reject ATN-001, out of scope."' --confirm --json
```

### REPIN_SPEC

Only for `SPEC_DRIFT`: the task moves to the newest approved revision. Criteria have new keys there, so list them and let the person choose:

```sh
deliver ac list --spec SPEC-001 --rev 2 --json
deliver attention resolve ATN-001 --decision REPIN_SPEC --to-rev 2 --criteria AC-004 \
  --actor owner-1 --comment 'Owner said: "Repin TASK-001 to rev 2 with AC-004."' --confirm --json
```

The task starts again as `DRAFT`. Its claim, artifact and receipts are gone. Next come `task ready`, `dispatch` and `task claim`.

### CANCEL

Nobody needs the task any more. It ends as `CANCELED`.

```sh
deliver attention resolve ATN-001 --decision CANCEL --actor owner-1 \
  --comment 'Owner said: "Cancel ATN-001, replaced by a newer plan."' --confirm --json
```

Without an open attention item, use `deliver task cancel TASK-001 --actor owner-1 --reason 'Owner said: "Cancel TASK-001, no longer needed."' --confirm --json`.
