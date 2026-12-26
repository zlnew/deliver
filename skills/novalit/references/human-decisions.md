# Human decisions

These decisions belong to a person. Your part: show the facts, name the choices, wait, run what they chose.

`--confirm` tells NovaLit that a person agreed. NovaLit cannot check that, so the promise is yours to keep. Without it you get `CONFIRM_REQUIRED` and nothing changes.

The owner decides and you only run the command, so the actor is the owner. The owner is the person who owns the project and made the decision. If somebody else asks you to approve or decide, do not record the owner's name; ask the owner.

For a human decision (approve, reject, request revision, repin, cancel, answer a question or accept without proof), record the owner's name in `--actor` only when the owner gave an explicit and current instruction to run exactly that decision. Quote that instruction in `--comment` or `--note`. Get the owner's name from the instruction itself or from the project's own instructions to agents (for example its README or AGENTS file), or what the owner told you. `NOVALIT_ACTOR` and the login name do not identify the owner. If you do not know the owner's name, ask, and never guess or use your own name.

Never decide for the owner on your own, and never approve or override your own work. Never count your own work as approved on your own initiative. An old or general instruction is not permission for a new decision. When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction; the owner decided, not you. For your own actions, such as submit or attest, your own name in `--actor` is right. In MCP, the same rule applies to `actor` and `"confirm": true`.

In the examples, `owner-1` and the text after `Owner said:` are placeholders; use the real name and the exact words the owner gave you, and never write a quote they did not say.

## Contents

- [Read the queue](#read-the-queue)
- [Why an item is open](#why-an-item-is-open)
- [Approve a spec revision](#approve-a-spec-revision)
- [Decisions on an attention item](#decisions-on-an-attention-item)

## Read the queue

```sh
novalit attention list --status OPEN --json
novalit attention show ATN-001 --json
```

Read `plans` for proposed revisions, `questions` for tasks that wait for an answer, and `items` for work that waits for a decision.

For a question, record the person's words with [task answer](cli-reference.md#novalit-task-answer). If the plan changed too, that stays a separate decision.

`attention show` has the reasons, the task and its receipts. Show the person the artifact address and hash, the failed or missing checks, any comment, and the light of the results: `novalit light ATT-001` prints it.

## Why an item is open

| Reason | Meaning | Decisions that work |
|---|---|---|
| `HUMAN_CRITERION` | A criterion needs a person | Approve, revise, reject, cancel |
| `SPEC_DRIFT` | The approved plan changed for this task | Repin or cancel only |

## Approve a spec revision

Approval freezes the revision. Open tasks move to `NEEDS_ATTENTION` with `SPEC_DRIFT` when the plan text or one of their requirements changes. Show the owner the open tasks first (`novalit task list --spec SPEC-001 --json`).

```sh
novalit spec show SPEC-001 --rev 1 --json
novalit spec approve SPEC-001 --rev 1 --actor owner-1 \
  --note 'Owner said: "Approve SPEC-001 rev 1."' --confirm --json
```

`data.drifted_tasks` lists the tasks that now need a decision.

If the person does not approve a proposed revision, they ask for changes with [spec revise](cli-reference.md#novalit-spec-revise) or refuse it with [spec reject](cli-reference.md#novalit-spec-reject). Both need their words. A replacement draft needs its own decision.

## Decisions on an attention item

### APPROVE

The work is accepted as it is. NovaLit writes a grant with mode `HUMAN_APPROVED`, and the task is `DELIVERED`.

```sh
novalit attention resolve ATN-001 --decision APPROVE --actor owner-1 \
  --comment 'Owner said: "Approve ATN-001."' --confirm --json
```

### Accept without proof

The person accepts the work although the evidence does not support it. Never suggest this as the easy way out. Say first which check is being ignored.

```sh
novalit task accept TASK-001 --actor owner-1 \
  --comment 'Owner said: "Accept TASK-001 because the missing check concerns a retired platform."' --confirm --json
```

The comment is required and must be the person's own reason. The grant has mode `HUMAN_OVERRIDE` for good. This needs submitted work and at least one failed or missing PROOF check. If only your sign-off is missing, use APPROVE. Resolve `SPEC_DRIFT` first.

### REQUEST_REVISION

A comment is required. The task returns to OPEN. Results must wait for another submission.

```sh
novalit attention resolve ATN-001 --decision REQUEST_REVISION --actor owner-1 \
  --comment 'Owner said: "Ask for changes on ATN-001: add the totals per month."' --confirm --json
```

### REJECT

The work is refused and the task ends as `REJECTED`. It cannot be opened again; more work needs a new task.

```sh
novalit attention resolve ATN-001 --decision REJECT --actor owner-1 \
  --comment 'Owner said: "Reject ATN-001, out of scope."' --confirm --json
```

### REPIN_SPEC

Only for `SPEC_DRIFT`: the task moves to the newest approved revision. Criteria have new keys there, so list them and let the person choose:

```sh
novalit ac list --spec SPEC-001 --rev 2 --json
novalit attention resolve ATN-001 --decision REPIN_SPEC --to-rev 2 --criteria AC-003 \
  --actor owner-1 --comment 'Owner said: "Repin TASK-001 to rev 2 with AC-003."' --confirm --json
```

The task is OPEN again without work. Submit against the new revision.

### CANCEL

Nobody needs the task any more. It ends as `CANCELED`.

```sh
novalit attention resolve ATN-001 --decision CANCEL --actor owner-1 \
  --comment 'Owner said: "Cancel ATN-001, replaced by a newer plan."' --confirm --json
```

Without an open attention item, use `novalit task cancel TASK-001 --actor owner-1 --reason 'Owner said: "Cancel TASK-001, no longer needed."' --confirm --json`.
