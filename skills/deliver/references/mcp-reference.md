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

### flow_get

Read only. The steps of a project: `data.body`, and the list of all versions. The newest one, unless you give `version`.

Required: `project`

Optional: `version`

```json
{"project": "example"}
```

### flow_set

Save the steps of a project as a new version. The rules are in [flow set](cli-reference.md#deliver-flow-set). Only when the owner asked for these steps: they decide who checks work and when the owner is asked.

Required: `project`, `flow`

Optional: none

```json
{"project": "example", "flow": {"start": "write", "steps": {"write": {"do": "Write the report.", "minutes": 30, "makes": "artifact", "next": {"ok": "decide"}}}}}
```

### step_next

Take one step. Keep its token private. If none is free, read `waiting`.

Required: `project`

Optional: `can`

```json
{"project":"example","actor":"worker-1","can":["check"]}
```

### step_beat

Report progress with the same name and token.

Required: `project`, `task_key`, `take`

Optional: `says`

```json
{"project":"example","actor":"worker-1","task_key":"TASK-001","take":"<take from next>","says":"Writing"}
```

### step_done

Give an allowed answer. Include the artifact if needed. Never include secrets in stored text.

Required: `project`, `task_key`, `take`, `answer`

Optional: `note`, `artifact_uri`, `artifact_hash`, `artifact_text`, `flags`

When the step lists `allowed_flags` and the answer moves on, send `flags` with one entry per finding. Each has a unique listed `name` and `because` with 1 to 20 reasons of 1 to 300 characters each. Send `[]` when you found nothing. Otherwise omit the field.

```json
{"project":"example","actor":"worker-1","task_key":"TASK-001","take":"<take from next>","answer":"ok","artifact_uri":"report.md","artifact_hash":"<sha256 of the file>"}
```

### ref_upsert

Record a source document. The same hash again returns the first reference.

Required: `project`, `title`, `version`, `sha256`

Optional: `uri`, `text_excerpt`

```json
{"project": "example", "title": "Refund policy", "version": "v1", "sha256": "<sha256 of the file>", "uri": "policy.md"}
```

### spec_draft

Create a spec with `title`, or a new draft revision of an existing one with `spec_key`. Give exactly one of the two.

Required: `project`, `content`

Optional: `title`, `spec_key`

Errors: `CONFLICT` a draft is open already.

```json
{"project": "example", "title": "Refund report", "content": "Refunds close after 30 days."}
```

### req_upsert

Add a requirement to a draft, or change the one in `req_key`.

Required: `project`, `spec_key`, `rev`, `title`, `body`

Optional: `req_key`, `ref_keys`

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "title": "Currency", "body": "Amounts are in EUR.", "ref_keys": ["REF-001"]}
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

Each item of `criteria` has `kind` and `description`, and may have `ac_key` (to keep an existing one), `threshold`, `borderline_min` and `rule_json`.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```json
{"project": "example", "req_key": "REQ-001", "mode": "append", "criteria": [{"kind": "DETERMINISTIC", "description": "npm test exits with 0"}]}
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

Required: `project`, `spec_key`

Optional: `rev`

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1}
```

### task_plan

Create tasks as `DRAFT`. To make them ready, use `deliver task ready`; there is no tool for it.

Required: `project`, `spec_key`, `rev`, `tasks`

Optional: none

Each item of `tasks` has `title`, `risk` (`low`, `medium` or `high`) and `ac_keys`, and may have `target_uri`, `depends_on` and `description`.

Errors: `SPEC_NOT_APPROVED` the revision is a draft or was replaced.

```json
{"project": "example", "spec_key": "SPEC-001", "rev": 1, "tasks": [{"title": "Write the report", "risk": "low", "ac_keys": ["AC-001"]}]}
```

### task_dispatch

`READY` to `DISPATCHED`. Read `blocked` in the answer: it is no error.

Required: `project`, `task_keys`

Optional: none

```json
{"project": "example", "task_keys": ["TASK-001"]}
```

## Work

### task_list

Read only. Tasks in the project.

Required: `project`

Optional: `state`, `risk`, `spec_key`, `limit`, `cursor`

```json
{"project": "example", "state": "IN_PROGRESS"}
```

### task_get

Read only. One task with its flow version, step, holder, last 50 ended steps, criteria, receipts, open attention item and grant.

Required: `project`, `task_key`

Optional: none

```json
{"project": "example", "task_key": "TASK-001"}
```

### task_claim

Take a dispatched task.

Required: `project`, `task_key`

Optional: `agent_name`

Errors: `CONFLICT` it is claimed already; `INVALID_TRANSITION` it is not dispatched.

```json
{"project": "example", "task_key": "TASK-001", "agent_name": "worker-1"}
```

### task_submit_artifact

Bind a file to the task. `artifact_text` stores the content for reviewers: at most 256 KiB, the same bytes as the hash, never secrets. `ambiguity: true` needs `summary`.

Required: `project`, `task_key`, `artifact_uri`, `artifact_hash`

Optional: `ambiguity`, `summary`, `artifact_text`

Errors: `INVALID_TRANSITION` not claimed, waiting for a person, or finished; `ARTIFACT_HASH_MISMATCH` the text has another hash.

```json
{"project": "example", "task_key": "TASK-001", "artifact_uri": "report.md", "artifact_hash": "<sha256 of the file>", "summary": "Report with totals"}
```

### task_flag_ambiguity

Stop the task and ask a person what the spec means.

Required: `project`, `task_key`, `reason`

Optional: none

Errors: `INVALID_TRANSITION` the task is not claimed, or waits for a person already.

```json
{"project": "example", "task_key": "TASK-001", "reason": "Which currency?"}
```

## Check and decide

### attest_submit

Record a check result. `score` only for `EVAL`.

Required: `project`, `task_key`, `ac_key`, `artifact_hash`, `status`

Optional: `score`, `summary`, `evidence_uri`, `attestor`

Errors: `ARTIFACT_HASH_MISMATCH` the task has another hash; `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```json
{"project": "example", "task_key": "TASK-001", "ac_key": "AC-001", "artifact_hash": "<sha256 of the file>", "status": "PASS", "summary": "12 tests passed"}
```

### task_evaluate

Decide now with the receipts there are.

Required: `project`, `task_key`

Optional: none

Errors: `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```json
{"project": "example", "task_key": "TASK-001"}
```

### attention_list

Read only. Items that wait for a person. `status` is `OPEN` or `RESOLVED`.

Required: `project`

Optional: `status`, `limit`, `cursor`

```json
{"project": "example", "status": "OPEN"}
```

### attention_resolve

For a person to decide: `APPROVE`, `REQUEST_REVISION`, `REJECT`, `REPIN_SPEC` or `CANCEL`. `override` goes with `APPROVE` and needs `comment`. `REPIN_SPEC` needs `to_rev` and `ac_keys`.

Required: `project`, `attention_key`, `decision`, `confirm`

Optional: `override`, `comment`, `to_rev`, `ac_keys`

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is resolved already; `INVALID_TRANSITION` the reasons do not allow this decision.

```json
{"project": "example", "attention_key": "ATN-001", "decision": "APPROVE", "actor": "owner-1", "comment": "Owner said: \"Approve ATN-001.\"", "confirm": true}
```

## Resources

Read only. Handy when the client can read resources. A Markdown answer has the title, a JSON block with the other fields, and then the stored text.

| Address | Format | Content |
|---|---|---|
| `deliver://{project}/overview` | JSON | Counts and last grants |
| `deliver://{project}/refs` | JSON | Reference documents |
| `deliver://{project}/refs/{ref_key}` | Markdown | One reference |
| `deliver://{project}/specs/{spec_key}` | Markdown | The newest revision of a spec, even a draft |
| `deliver://{project}/tasks/{task_key}` | JSON | One task |
| `deliver://{project}/attention` | JSON | Open attention items |
| `deliver://{project}/grants/{grant_key}` | JSON | One grant |

## Only in the CLI

Only the 24 tools on this page exist over MCP. Every other command is in the CLI only: see the [CLI reference](cli-reference.md). If you have no shell, ask the person to run the command.
