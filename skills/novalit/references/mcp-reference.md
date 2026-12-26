# MCP reference

The tools do the same as the commands with similar names, under the same rules. Your client may show the names with a prefix.

## Contents

- [For every tool](#for-every-tool)
- [Plan](#plan)
- [Work](#work)
- [Check and decide](#check-and-decide)
- [Resources](#resources)
- [Only in the CLI](#only-in-the-cli)

## For every tool

- Leave out an optional argument you do not need. `null` is a `VALIDATION_ERROR`.
- Every tool that writes also takes `actor` and `idempotency_key`. The default actor is the name of the MCP client. For a retry repeat both.
- `"confirm": true` means that a person agreed to this action. For a human decision, `actor` is the owner's name, set only on their explicit and current instruction and quoted in `comment` or `note`; see [human decisions](human-decisions.md).
- A refused call has `isError: true` and the error in `structuredContent.error.code`. What to do: [troubleshooting](troubleshooting.md). Any tool can return `VALIDATION_ERROR`, `NOT_FOUND`, `UNAUTHORIZED`, `DAEMON_UNREACHABLE` and `INTERNAL_ERROR`; a tool that writes also `IDEMPOTENCY_CONFLICT`, and `CONFLICT` in an archived project. The lists below name only the others.
- In the examples, `<sha256 of the file>` stands for the 64 characters you computed.

## Plan

### project_list

Read only. List projects.

Required: none

Optional: `limit`, `cursor`

```json
{}
```

### spec_draft

Create a spec with `title`, or a new draft revision of an existing one with `spec_key`. Give exactly one of the two.

Required: `project`, `content`

Optional: `title`, `spec_key`

A new draft copies the newest requirements and checks. It replaces any waiting draft. Approving the old draft returns `INVALID_TRANSITION` and names the replacement revision. Read it before asking for approval again.

```json
{"project": "example", "title": "Refund report", "content": "Refunds close after 30 days."}
```

### req_upsert

Add a requirement to a draft, or change the one in `req_key`.

Required: `project`, `spec_key`, `rev`, `title`, `body`

Optional: `req_key`

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "title": "Currency", "body": "Amounts are in EUR."}
```

### req_remove

Remove a requirement and its criteria from a draft. Ask the person first.

Required: `project`, `spec_key`, `rev`, `req_key`, `confirm`

Optional: none

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

Owner said: "Remove REQ-001 from SPEC-001 rev 1."

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "req_key": "REQ-001", "actor": "owner-1", "confirm": true}
```

### criteria_set

Set the criteria of a requirement in a draft. `mode` is `append` or `replace`; `replace` drops every criterion you do not list.

Required: `project`, `req_key`, `mode`, `criteria`

Optional: none

Each item needs `kind` and `description`. Keep an existing criterion with `ac_key`.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```json
{"project": "example", "req_key": "REQ-001", "mode": "append", "criteria": [{"kind": "PROOF", "description": "npm test exits with 0"}]}
```

### spec_propose

Ask for a decision. Every requirement needs a check. Editing a proposal returns it to `WRITING`.

Required: `project`, `spec_key`, `rev`

Optional: none

Errors: `INVALID_TRANSITION`

```json
{"project":"example","spec_key":"SPEC-001","rev":1}
```

### spec_decide

Use `REQUEST_REVISION` for changes or `REJECT` to close the proposed revision. The comment must be nonblank and at most 2000 characters. Read the decision in `proposal.state` and `proposal.words`.

Required: `project`, `spec_key`, `rev`, `decision`, `comment`, `confirm`

Optional: none

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```json
{"project":"example","spec_key":"SPEC-001","rev":1,"decision":"REQUEST_REVISION","actor":"owner-1","comment":"Owner said: \"Include the date.\"","confirm":true}
```

### spec_approve

For a person to decide. Freezes the revision.

Required: `project`, `spec_key`, `rev`, `confirm`

Optional: `note`

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is not a draft.

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "actor": "owner-1", "note": "Owner said: \"Approve SPEC-001 rev 1.\"", "confirm": true}
```

### spec_get

Read only. One revision with requirements and criteria. Without `rev` the newest, even a draft.

Each requirement and check has `proof`. A check is `PROVEN` when no open task carries it and the newest delivery for it holds a pass or the requested human approval. It is `FAILED` if an open task's latest result for its current version failed. Otherwise it has `NO_PROOF`. Canceled and rejected tasks do not count. Accepting incomplete work leaves only the passed checks proven.

A requirement needs at least one check and all must be proven. One failed check makes it fail. Changing a check or its requirement text calls for new proof. Drafts always show `NO_PROOF`. Their `approved` field gives the approved revision and its `proven` counts, or null.

Required: `project`, `spec_key`

Optional: `rev`

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1}
```

## Work

### task_plan

Create OPEN tasks.

Required: `project`, `spec_key`, `rev`, `tasks`

Optional: none

Each task needs `title` and `ac_keys`. Optional fields are `target_uri` and `description`.

Errors: `SPEC_NOT_APPROVED` the revision is a draft or was replaced.

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "tasks": [{"title": "Write the report", "ac_keys": ["AC-001"]}]}
```

### task_list

Read only. Tasks in the project.

Required: `project`

Optional: `state`, `spec_key`, `limit`, `cursor`

```json
{"project": "example", "state": "OPEN"}
```

### task_get

Read only. One task with its checks, work, attention item and grant. In task lists and details, each check shows PASSED, FAILED or MISSING for the current version. A result gives the sender in `attestor`. The flag `by_worker` means the same name submitted this version. Names are unverified.

Required: `project`, `task_key`

Optional: none

```json
{"project": "example", "task_key": "TASK-001"}
```

### task_ask

Ask one question on an active task. It blocks completion until answered. Give nonblank text of up to 2000 characters.

Required: `project`, `task_key`, `question`

Optional: none

Errors: `INVALID_TRANSITION`

```json
{"project":"example","task_key":"TASK-001","question":"Include refunds?"}
```

### task_answer

Answer the open question with nonblank text of up to 2000 characters. Read `questions` on the task for the history.

Required: `project`, `task_key`, `answer`, `confirm`

Optional: none

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```json
{"project":"example","task_key":"TASK-001","actor":"owner-1","answer":"Owner said: \"Include all refunds.\"","confirm":true}
```

### task_accept

Accept work without proof on explicit owner instruction.

Required: `project`, `task_key`, `comment`, `confirm`

Optional: none

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```json
{"project":"example","task_key":"TASK-001","actor":"owner-1","comment":"Owner said: \"Accept TASK-001 because this case is outside scope.\"","confirm":true}
```

### task_submit_artifact

Bind a file to the task. `artifact_text` stores the content for reviewers: at most 256 KiB, the same bytes as the hash, never secrets.

Required: `project`, `task_key`, `artifact_uri`, `artifact_hash`

Optional: `summary`, `artifact_text`

Errors: `INVALID_TRANSITION` waiting for a person, or finished; `ARTIFACT_HASH_MISMATCH` the text has another hash.

```json
{"project": "example", "task_key": "TASK-001", "artifact_uri": "report.md", "artifact_hash": "<sha256 of the file>", "summary": "Report with totals"}
```

## Check and decide

### attest_submit

`light` is the text of what you really saw, up to 256 KB. A PASS needs it, a FAIL can omit it. Look for secrets first: nobody can take the copy out later. Use the terminal or REST for a picture.

Required: `project`, `task_key`, `ac_key`, `artifact_hash`, `status`

Optional: `summary`, `evidence_uri`, `attestor`, `light`

Errors: `ARTIFACT_HASH_MISMATCH` the task has another hash; `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```json
{"project": "example", "task_key": "TASK-001", "ac_key": "AC-001", "artifact_hash": "<sha256 of the file>", "status": "PASS", "light": "Tests: 12 passed, 0 failed", "summary": "12 tests passed"}
```

### light_get

Read only. Get the text, or the type and size of a picture.

Required: `project`, `att_key`

```json
{"project": "example", "att_key": "ATT-001"}
```

### attention_list

Read only. Items that wait for a person. `status` is `OPEN` or `RESOLVED`. The first open or unfiltered page includes proposed revisions in `plans` and unanswered questions on active tasks in `questions`. Later pages and resolved lists return both arrays empty. The cursor pages through task attention items.

Required: `project`

Optional: `status`, `limit`, `cursor`

```json
{"project": "example", "status": "OPEN"}
```

### attention_resolve

Choose APPROVE, REQUEST_REVISION, REJECT, REPIN_SPEC or CANCEL.

Required: `project`, `attention_key`, `decision`, `confirm`

Optional: `comment`, `to_rev`, `ac_keys`

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is resolved already; `INVALID_TRANSITION` the reasons do not allow this decision.

```json
{"project": "example", "attention_key": "ATN-001", "decision": "APPROVE", "actor": "owner-1", "comment": "Owner said: \"Approve ATN-001.\"", "confirm": true}
```

## Resources

Read only. Handy when the client can read resources. A Markdown answer has the title, a JSON block with the other fields, and then the stored text.

| Address | Format | Content |
|---|---|---|
| `novalit://{project}/overview` | JSON | Counts and last grants |
| `novalit://{project}/specs/{spec_key}` | Markdown | The newest revision of a spec, even a draft |
| `novalit://{project}/tasks/{task_key}` | JSON | One task |
| `novalit://{project}/attention` | JSON | Open attention items |
| `novalit://{project}/grants/{grant_key}` | JSON | One grant |

## Only in the CLI

Only the 20 tools on this page exist over MCP. Every other command is in the CLI only: see the [CLI reference](cli-reference.md). If you have no shell, ask the person to run the command.
