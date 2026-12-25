---
name: deliver
description: Runs Deliver, a local-first gate that decides whether agent work has enough evidence to count as done, through the deliver CLI or its MCP tools. Covers planning specs, requirements, acceptance criteria and tasks; claiming a task and submitting an artifact with its SHA-256; recording evidence; preparing approval or rejection for a person in the attention queue; and running the server, database, events and webhooks. Use when a request names Deliver, a key such as TASK-012, SPEC-003, AC-004, ATN-001 or GRT-001, a DELIVER_ environment variable or a Deliver error code, or asks to claim, submit, attest, approve or unblock work that a spec and a delivery gate control. Not for deploying, shipping or sending something in general, and not for other task trackers.
---

# Deliver

Deliver answers one question: does the evidence for this exact version of a file meet the approved criteria? It does not run tests or judge files. A worker submits a file with its SHA-256, an evaluator records check results for that SHA-256, and Deliver either finishes the task or asks a person.

## Never

- Never decide for the owner on your own, and never approve, reject or override your own work; never ask another agent to do it for you. A person decides.
- Never count your own work as approved on your own initiative. When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction. You do not decide it; the owner did.
- Never invent an artifact hash, or copy one from a message. Compute it from the bytes of the file you submit or checked.
- Never pass `--confirm` (or `"confirm": true`) for a human decision without the owner's explicit and current instruction to run exactly that decision. First show the person the item. Pass it only after they chose that exact action on that exact key.
- Never treat an old or general instruction as permission for a new decision.
- For a human decision, record the owner's name in `--actor` only on the owner's explicit and current instruction to run exactly that decision, and quote that instruction in `--comment` or `--note`. If you do not know the owner's name, ask; never guess or use your own name.
- For what you do yourself, such as claim, submit or attest, your own name in `--actor` is right.
- Never print, log or save a token, and never put one in a command. The person sets `DELIVER_TOKEN`; you only use it.
- Never edit the database file directly, not even to repair it. Use commands only.
- Never retry a write with a new idempotency key when you do not know whether the first try worked. Repeat the same command with the same key and the same `--actor`. If you used no key, read the state first.
- Never record a result for a check that you did not run on those exact bytes.

If a rule blocks you, stop and tell the person what you need.

## Before the first command

1. Use the CLI with `--json`, or the MCP tools. Both follow the same rules. Always pass `--json` to read keys: without it `task list` shows the spec key and `task show` prints no key. Lists such as criteria are missing too.
2. Read the answer, not only the exit code. Success is `{"ok":true,"data":…}`, failure is `{"ok":false,"error":{"code":…}}`. Look up a code in [troubleshooting](references/troubleshooting.md).
3. Name the project with `--project` or `DELIVER_PROJECT`.
4. Check which database you talk to. A command without a server creates a missing database file, so a wrong path looks like an empty Deliver. If `DELIVER_SERVER` is set, all work goes to that server.

If `deliver` or its MCP tools are missing, or a tool must be connected, point the person to `install.sh` in the Deliver repository.

## Words

| Word | Key | Meaning |
|---|---|---|
| spec | `SPEC-001` | What must be true, in numbered revisions. An approved revision never changes. |
| requirement, criterion | `REQ-001`, `AC-001` | A part of one spec revision, and a check on it. A new revision gives both new keys. |
| task | `TASK-001` | One piece of work, pinned to one spec revision and a list of criteria. |
| artifact | SHA-256 | The file the worker submits. Deliver knows it by its hash. |
| receipt | `ATT-001` | One check result for one criterion and one hash. The command is `attest`. |
| attention item | `ATN-001` | A question that a person must answer. |
| grant | `GRT-001` | The permanent record that a task was delivered. |

A task moves through these states:

```text
DRAFT > READY > DISPATCHED > IN_PROGRESS > SUBMITTED > EVALUATING > DELIVERED
                                  ^            |            |
                                  |            v            v
                                  +------- NEEDS_ATTENTION -----> DELIVERED, REJECTED or CANCELED
```

`DELIVERED`, `REJECTED` and `CANCELED` are final. When a newer revision of its spec is approved, every task that is not final goes to `NEEDS_ATTENTION`.

## Choose your role

Take one role per task. Read its file before you act; the short steps here are only the outline.

**Worker**, you were given a task to do. Read [worker flow](references/worker-flow.md).

1. Read the task and its pinned spec revision.
2. Claim the task.
3. Do the work, compute the hash, submit.
4. Unclear spec? Flag it and stop. Do not guess.
5. Wait for the gate. Submitted is not delivered.

**Evaluator**, you check work that somebody else submitted. Read [evaluator flow](references/evaluator-flow.md).

1. Read the pinned criteria and the submitted hash.
2. Make sure that your copy of the file has that hash.
3. Run each check and record its result, a failure too.

**Helper of a person who decides**. The owner is the person who owns the project and made the decision. Read [human decisions](references/human-decisions.md).

1. List the open attention items and show the reasons and the evidence.
2. Explain the possible decisions. Let the person choose.
3. Run the one command they chose, and report the new state.

**Planner**, you turn a request into a spec and tasks. The next two sections are all you need.

**Operator**, you set up or run Deliver. Read [setup and operations](references/setup-and-operations.md). For events, notifications and webhooks read [events and webhooks](references/events-and-webhooks.md).

For the arguments of one command or tool, look it up in the [CLI reference](references/cli-reference.md) or the [MCP reference](references/mcp-reference.md).

## Plan the work

Write criteria that somebody else can check without asking you.

| Kind | Use it for | Closed by |
|---|---|---|
| `DETERMINISTIC` | A command that passes or fails | A receipt |
| `SPEC` | The work follows the written rules | A receipt |
| `EVAL` | A score from 0 to 1, with a threshold | A receipt with a score |
| `HUMAN` | Taste, risk or law | A person. Receipts are refused. |

```sh
deliver ref add --title "Refund policy" --version v1 --file policy.md --json
deliver spec create --title "Refund report" --content-file spec.md --json
deliver req add SPEC-001 --rev 1 --title "Refund window" --body "Refunds close after 30 days." --refs REF-001 --json
deliver ac add REQ-001 --kind DETERMINISTIC --description "npm test exits with 0" --json
deliver spec show SPEC-001 --rev 1 --json
```

Use the keys from each answer; the ones here are examples. Then stop: show the person the revision and ask for approval. How they approve is in [human decisions](references/human-decisions.md#approve-a-spec-revision).

## Create tasks after approval

```sh
deliver task create --spec SPEC-001 --rev 1 --title "Write the refund report" --risk low --criteria AC-001 --json
deliver task ready TASK-001 --json
deliver dispatch TASK-001 --json
```

- Without a flow, only `--risk low` can finish without a person. In a flow, risk is a note. Report flags as the step requires. Checks that need a person still need sign-off.
- `dispatch` exits with 0 even when it dispatched nothing. Read `data.blocked`.
- A task with `--depends-on` becomes ready only after those tasks are delivered.
- MCP has only the tools in the [MCP reference](references/mcp-reference.md). `task ready`, for example, needs the CLI.
