# Troubleshooting

Find the `error.code`, read what it means, do what it says. With `--json` the error is on standard output, without it on standard error. The message is short and general, so the code and the current state tell you more.

## Contents

- [Rules for every code](#rules-for-every-code)
- [Error codes](#error-codes)

## Rules for every code

1. Do not repeat a refused command unchanged. Read the state first: `novalit task show TASK-001 --json`.
2. Respect refusals. Never edit the database to bypass them.
3. If the fix is a decision, ask the person.

## Error codes

### VALIDATION_ERROR

Exit 2, HTTP 400. An argument is missing, unknown or has a wrong form.

Do: compare the call with the [CLI reference](cli-reference.md) or the [MCP reference](mcp-reference.md). Common causes:

- No project: set `--project`.
- A hash that is not 64 lowercase hex characters.
- A receipt for a `HUMAN` criterion, or for one that is not pinned to the task.
- A PASS without light, or light that is empty, too large, or not text, PNG, JPEG or WebP.
- A proposed spec with a requirement that has no check.
- An unknown event name for a listener.
- `init`, `serve`, `mcp http` or the flag `--db` while `NOVALIT_SERVER` is set.
- In MCP, `null` for an optional argument. Leave it out.

### UNAUTHORIZED

Exit 3, HTTP 401, or 403 for a host name the server does not trust. The token is wrong or missing.

Do: ask the person to set `NOVALIT_TOKEN`. Do not search files or the environment for a token, and do not print the variable to check it.

### CONFIRM_REQUIRED

Exit 4, HTTP 403. The action needs a person's agreement. Nothing changed.

Do: ask the person, as described in [human decisions](human-decisions.md). Never just add `--confirm`.

### NOT_FOUND

Exit 5, HTTP 404. This project has no such key, or there is no such project.

Do: check the project, then list the keys. If everything seems to be gone, you probably use another database: `novalit init --json` shows the file in `data.db`.

### CONFLICT

Exit 6, HTTP 409. Something else came first: the item is resolved, the project name exists, the project is archived, or the database was busy.

Do: read the state. If somebody else has the task, take another one. If only the database was busy, repeat the same command with the same key. From `grant verify` it means that the key does not exist (check with `novalit grant list`), or that a grant was changed. In the second case stop writing and tell the person.

### INVALID_TRANSITION

Exit 6, HTTP 409. The task, spec or item is not in a state that allows this.

Do: read the state. Common causes:

- The task has an open question. It cannot finish and takes no second question until a person answers.
- The task is NEEDS_ATTENTION. A person must decide first.
- `needs_new_work` is true, or nothing was submitted. Submit before you send results.
- The task is finished. More work needs a new task.
- The revision is approved, rejected or replaced. Make a new draft.
- A decision on a proposal, but the draft is not proposed.

### SPEC_NOT_APPROVED

Exit 6, HTTP 422. The task points to a revision that is a draft or was replaced by a newer one.

Do: use the newest approved revision, or ask the person to approve the draft.

### ARTIFACT_HASH_MISMATCH

Exit 6, HTTP 409. The hash does not belong to the bytes in question.

Do: hash the file again.

- On `attest`: the worker submitted other bytes. Get the new file and run the check again.
- On `task submit` with `--text-file`: the file and the hash do not match. Compute the hash from that same file.
- On a decision: the stored copy is damaged. Tell the person.

### IDEMPOTENCY_CONFLICT

Exit 6, HTTP 409. This key was used for a different request. A different `--actor` makes it a different request too.

Do: for a retry, repeat the first command exactly. For a new action, use a new key. Read the state if you are not sure which of the two it is.

### DAEMON_UNREACHABLE

Exit 7, no HTTP answer. The server did not answer, or not in time. A write may have happened.

Do: ask the person whether the server runs. For a write, repeat the same command with the same idempotency key and `--actor` within 24 hours: NovaLit returns the first answer and does nothing twice. Without a key, read the state before you try again. Do not switch to `--db`; that is another database, or the same one behind the back of the server.

### INTERNAL_ERROR

Exit 1, HTTP 500. NovaLit could not do its work: the file is not a NovaLit database, belongs to a newer version, cannot be written, or was busy behind a server.

Do: repeat once with the same key. If it fails again, compare `novalit --version` with the version that last used the file, and tell the person. Leave the file alone.
