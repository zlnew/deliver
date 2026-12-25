# Troubleshooting

Find the `error.code`, read what it means, do what it says. With `--json` the error is on standard output, without it on standard error. The message is short and general, so the code and the current state tell you more.

## Contents

- [Rules for every code](#rules-for-every-code)
- [Error codes](#error-codes)
- [No error, but not what you expected](#no-error-but-not-what-you-expected)

## Rules for every code

1. Do not repeat a refused command unchanged. Read the state first: `deliver task show TASK-001 --json`.
2. Do not get around a refusal with another key, a lower risk, `--override` or the database file.
3. If the fix is a decision, ask the person.

## Error codes

### VALIDATION_ERROR

Exit 2, HTTP 400. An argument is missing, unknown or has a wrong form.

Do: compare the call with the [CLI reference](cli-reference.md) or the [MCP reference](mcp-reference.md). Common causes:

- No project: set `--project`.
- A flow that is refused: `error.details.reason` says why and `error.details.at` names the step or flag. The reasons are in [flow set](cli-reference.md#deliver-flow-set).
- A hash that is not 64 lowercase hex characters.
- `--score` missing for an `EVAL` criterion, given for another kind, or not in agreement with `--status`.
- A receipt for a `HUMAN` criterion, or for one that is not pinned to the task.
- A webhook secret without `env:` in front of the variable name.
- `--ambiguity` without `--note`, or `--override` without `--comment`.
- `init`, `serve`, `mcp http` or the flag `--db` while `DELIVER_SERVER` is set.
- In MCP, `null` for an optional argument. Leave it out.

### UNAUTHORIZED

Exit 3, HTTP 401, or 403 for a host name the server does not trust. The token is wrong or missing.

Do: ask the person to set `DELIVER_TOKEN`. Do not search files or the environment for a token, and do not print the variable to check it.

### CONFIRM_REQUIRED

Exit 4, HTTP 403. The action needs a person's agreement. Nothing changed.

Do: ask the person, as described in [human decisions](human-decisions.md). Never just add `--confirm`.

### NOT_FOUND

Exit 5, HTTP 404. This project has no such key, or there is no such project.

Do: check the project, then list the keys. If everything seems to be gone, you probably use another database: `deliver init --json` shows the file in `data.db`.

### TAKEN_BY_OTHER

Exit 6, HTTP 409. This take does not belong to you.

Do: Ask for another step.

### TIME_IS_UP

Exit 6, HTTP 409. The time for this step ran out.

Do: Ask for a fresh step before continuing.

### ANSWER_NOT_ALLOWED

Exit 6, HTTP 409. The step does not allow this answer.

Do: Choose one of the listed answers.

### CONFLICT

Exit 6, HTTP 409. Something else came first: the task is claimed, the item is resolved, the project name exists, a draft revision is already open, the project is archived, or the database was busy.

Do: read the state. If somebody else has the task, take another one. If only the database was busy, repeat the same command with the same key. From `grant verify` it means that the key does not exist (check with `deliver grant list`), or that a grant was changed. In the second case stop writing and tell the person.

### INVALID_TRANSITION

Exit 6, HTTP 409. The task, spec or item is not in a state that allows this.

Do: read the state and use this table.

| You tried | Usual reason | Next step |
|---|---|---|
| Claim | The task is not `DISPATCHED` | Ask the planner |
| Submit | `NEEDS_ATTENTION` | A person decides first |
| Submit, cancel | The task is finished | It needs a new task |
| Attest, evaluate | Nothing is submitted, or a person must decide | Wait |
| Attest, evaluate | The task is already finished | Nothing; no more evidence is taken |
| Approve an item | A check failed or is missing, or the spec changed | Show the reasons to the person |
| Change a requirement or criterion | The revision is approved, or was replaced by a newer one | Change the open draft, or make one with `spec draft-rev` |

### SPEC_NOT_APPROVED

Exit 6, HTTP 422. The task points to a revision that is a draft or was replaced by a newer one.

Do: use the newest approved revision, or ask the person to approve the draft.

### DEPENDENCY_UNMET

Exit 6, HTTP 422. The task waits for another task that is not `DELIVERED`.

Do: read `data.depends_on` of the task and finish those tasks first.

### ARTIFACT_HASH_MISMATCH

Exit 6, HTTP 409. The hash does not belong to the bytes in question.

Do: hash the file again.

- On `attest`: the worker submitted other bytes. Get the new file and run the check again.
- On `task submit` with `--text-file`, or on `ref add`: the file and the hash do not match. Compute the hash from that same file.
- On a decision: the stored copy is damaged. Tell the person.

### IDEMPOTENCY_CONFLICT

Exit 6, HTTP 409. This key was used for a different request. A different `--actor` makes it a different request too.

Do: for a retry, repeat the first command exactly. For a new action, use a new key. Read the state if you are not sure which of the two it is.

### DAEMON_UNREACHABLE

Exit 7, no HTTP answer. The server did not answer, or not in time. A write may have happened.

Do: ask the person whether the server runs. For a write, repeat the same command with the same idempotency key and `--actor` within 24 hours: Deliver returns the first answer and does nothing twice. Without a key, read the state before you try again. Do not switch to `--db`; that is another database, or the same one behind the back of the server.

### INTERNAL_ERROR

Exit 1, HTTP 500. Deliver could not do its work: the file is not a Deliver database, belongs to a newer version, cannot be written, or was busy behind a server.

Do: repeat once with the same key. If it fails again, compare `deliver --version` with the version that last used the file, and tell the person. Leave the file alone.

## No error, but not what you expected

- `dispatch` says `ok` and nothing happened: read the reasons in `data.blocked`.
- The task stays `SUBMITTED`: it has only `HUMAN` criteria. Run `deliver task evaluate TASK-001 --json`.
- The task stays `EVALUATING`: receipts are missing, see `data.missing_gates`.
- The spec looks different from the task: you read another revision. Pass `--rev`.
- A list is short: a page has 50 rows. Pass `meta.next_cursor` as `--cursor`, or a `--limit` up to 200.
- `ref list --query` finds nothing: it matches whole words, not parts of words.
