---
name: novalit
description: Runs NovaLit, a local-first gate that decides whether agent work has enough evidence to count as done, through the novalit CLI or its MCP tools. Covers planning specs, requirements, acceptance criteria and tasks; submitting an artifact with its SHA-256; recording evidence; preparing approval or rejection for a person in the attention queue; and running the server, database, events and listeners. Use when a request names NovaLit, a key such as TASK-012, SPEC-003, AC-004, ATN-001 or GRT-001, a NOVALIT_ environment variable or a NovaLit error code, or asks to submit, attest, approve or unblock work that a spec and a delivery gate control. Not for deploying, shipping or sending something in general, and not for other task trackers.
---

# NovaLit

NovaLit believes the result it gets, and anybody can write a name. It runs no tests. Check the bytes, evidence and author before you trust a result.

Light is what you really saw when you ran a check: its output, or a screenshot. A PASS needs light, and NovaLit refuses one without it. A FAIL can come without. Look for secrets before you send it, because nobody can take the copy out later. Shorten long output yourself and say what you left out; NovaLit never cuts it for you.

## Never

- Never decide for the owner on your own, and never approve, reject or override your own work; never ask another agent to do it for you. A person decides.
- Never count your own work as approved on your own initiative. When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction. You do not decide it; the owner did.
- Never invent an artifact hash, or copy one from a message. Compute it from the bytes of the file you submit or checked.
- Never pass `--confirm` (or `"confirm": true`) for a human decision without the owner's explicit and current instruction to run exactly that decision. First show the person the item. Pass it only after they chose that exact action on that exact key.
- Never treat an old or general instruction as permission for a new decision.
- For a human decision, record the owner's name in `--actor` only on the owner's explicit and current instruction to run exactly that decision, and quote that instruction in `--comment` or `--note`. If you do not know the owner's name, ask; never guess or use your own name.
- For what you do yourself, such as submit or attest, your own name in `--actor` is right.
- Never print, log or save a token, and never put one in a command. The person sets `NOVALIT_TOKEN`; you only use it.
- Never edit the database file directly, not even to repair it. Use commands only.
- Never retry a write with a new idempotency key when you do not know whether the first try worked. Repeat the same command with the same key and the same `--actor`. If you used no key, read the state first.
- Never record a result for a check that you did not run on those exact bytes.

If a rule blocks you, stop and tell the person what you need.

## Before the first command

1. Use the CLI with `--json`, or the MCP tools. Both follow the same rules. Read `proof` on each requirement and check in `spec show`. Read `checks` in `task show` for current results and sender names.
2. Read the answer, not only the exit code. Success is `{"ok":true,"data":…}`, failure is `{"ok":false,"error":{"code":…}}`. Look up a code in [troubleshooting](references/troubleshooting.md).
3. Name the project with `--project` or `NOVALIT_PROJECT`.
4. Check which database you talk to. A command without a server creates a missing database file, so a wrong path looks like an empty NovaLit. If `NOVALIT_SERVER` is set, all work goes to that server.

If `novalit` or its MCP tools are missing, or a tool must be connected, point the person to `install.sh` in the NovaLit repository.

On the web page a plan is a star, a requirement a planet, a task a probe, a submission a launch, a result a signal, the list of grants the horizon and a listener a beacon. Dark means no proof yet, eclipsed means failed, lit means proven. A person may use these words; in commands and in your answers use spec, requirement, task and result.

## Choose your role

Take one role per task. Read its file before you act; the short steps here are only the outline.

**Worker**, you were given a task to do. Read [worker flow](references/worker-flow.md).

1. Read the task and its pinned spec revision. If something is unclear, ask with `task ask`.
2. Submit your work with its hash. Read the checks to see what is missing.

**Evaluator**, you check work that somebody else submitted. Read [evaluator flow](references/evaluator-flow.md).

1. Read the pinned criteria and the submitted hash.
2. Make sure that your copy of the file has that hash.
3. Run each check, look for secrets in what you saw, and record the result with its light. Record a failure too.

**Helper of a person who decides**. The owner is the person who owns the project and made the decision. Read [human decisions](references/human-decisions.md).

1. List what waits: proposed specs, questions and attention items. Show the reasons and the light.
2. Explain the possible decisions. Let the person choose.
3. Run the one command they chose, and report the new state.

**Planner**, you turn a request into a spec and tasks. The next two sections are all you need.

**Operator**, you set up or run NovaLit. Read [setup and operations](references/setup-and-operations.md). For events, notifications and listeners read [events and listeners](references/events-and-listeners.md).

For the arguments of one command or tool, look it up in the [CLI reference](references/cli-reference.md) or the [MCP reference](references/mcp-reference.md).

## Plan the work

Use PROOF for a check someone can run. It is the default. Use HUMAN for a decision only the owner can make.

```sh
novalit spec create --title "Refund report" --content-file spec.md --json
novalit req add SPEC-001 --rev 1 --title "Refund window" --body "Refunds close after 30 days." --json
novalit ac add REQ-001 --kind PROOF --description "npm test exits with 0" --json
novalit spec show SPEC-001 --rev 1 --json
novalit spec propose SPEC-001 --rev 1 --json
```

Use the keys from each answer; the ones here are examples. `spec propose` puts the draft on the person's list. Then stop: show them the revision and ask for a decision. How they decide is in [human decisions](references/human-decisions.md#approve-a-spec-revision).

## Create tasks after approval

```sh
novalit task create --spec SPEC-001 --rev 1 --title "Write the refund report" --criteria AC-001 --json
```

Tasks start OPEN. A missing or failed result keeps them open. An open question holds the task open too. When all proof passes and every question has an answer, NovaLit issues a grant or asks for the required human approval.
