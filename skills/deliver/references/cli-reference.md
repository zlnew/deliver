# CLI reference

Angle brackets mark a key you must give, square brackets something you may leave out. Examples use the keys of a small project named `example`; take yours from the answers.

## Contents

- [For every command](#for-every-command)
- [Setup](#setup)
- [Projects](#projects)
- [Specs, requirements and criteria](#specs-requirements-and-criteria)
- [Tasks](#tasks)
- [Evidence and decisions](#evidence-and-decisions)
- [Webhooks, events and export](#webhooks-events-and-export)

## For every command

| Flag | Variable | Meaning |
|---|---|---|
| `--json` | `DELIVER_JSON` | JSON answer. Always use it. |
| `--project` | `DELIVER_PROJECT` | The project. Needed by all commands that work on one. |
| `--db` | `DELIVER_DB` | Database file |
| `--server` | `DELIVER_SERVER` | Address of a running server, instead of a file |
| `--token` | `DELIVER_TOKEN` | Token of the server. Use the variable, not the flag. |
| `--actor` | `DELIVER_ACTOR` | Name written into the history. For a human decision, the owner's name; see [human decisions](human-decisions.md). |
| `--idempotency-key` | | For writes: 1 to 128 letters, digits, `.`, `_`, `:` or `-`. The same request with the same key runs once in 24 hours. |
| `--quiet`, `-q` | | Less text without `--json` |
| `--help`, `-h` | | Help for any command |
| `--version`, `-V` | | Version of the binary, only as `deliver --version` |

`DELIVER_PUBLIC_HOST` belongs to `--public-host` of `serve` and `mcp http`.

An answer is `{"ok":true,"data":…,"meta":{"next_cursor":…}}`. Lists take `--limit` (1 to 200, default 50) and `--cursor`.

Every command can return `VALIDATION_ERROR` and `INTERNAL_ERROR`, with a key or project also `NOT_FOUND`, with a server also `UNAUTHORIZED` and `DAEMON_UNREACHABLE`. A write can also return `IDEMPOTENCY_CONFLICT`, and `CONFLICT` in an archived project. The lists below name only the others. What to do: [troubleshooting](troubleshooting.md).

## Setup

### deliver init

`deliver init`

Creates the database, or brings it to the schema of this binary. Safe to repeat. `data.db` is the file.

```sh
deliver init --json
```

### deliver doctor

`deliver doctor`

Schema version, integrity check, grant chain and outbox counts.

```sh
deliver doctor --json
```

### deliver serve

`deliver serve [--bind ADDR] [--no-ui] [--no-webhooks] [--public-host HOST]`

REST API and web page. Runs until stopped. Default address: `127.0.0.1:7420`. `--public-host` can be repeated.

```sh
deliver serve --bind 127.0.0.1:7420
```

### deliver mcp stdio

`deliver mcp stdio`

MCP tools over standard input and output, for a program that starts it. `--project` limits it to one project.

```sh
deliver mcp stdio --project example
```

### deliver mcp http

`deliver mcp http [--bind ADDR] [--public-host HOST]`

MCP tools over HTTP at the path `/mcp`. Runs until stopped. Default address: `127.0.0.1:7421`.

```sh
deliver mcp http --bind 127.0.0.1:7421
```

## Projects

### deliver project create

`deliver project create <SLUG> --name NAME [--description TEXT]`

The slug uses lowercase letters, digits and hyphens.

Errors: `CONFLICT` the slug exists.

```sh
deliver project create example --name "Example" --json
```

### deliver project list

`deliver project list [--limit N] [--cursor C]`

Archived projects are left out.

```sh
deliver project list --json
```

### deliver project show

`deliver project show <SLUG>`

Number of tasks per state, drafts, open attention items and last grants.

```sh
deliver project show example --json
```

### deliver project archive

`deliver project archive <SLUG> --confirm`

For a person to decide. The project becomes read only, for good.

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is archived already.

```sh
# Owner said: "Archive project example."
deliver project archive example --actor owner-1 --confirm --json
```

## Specs, requirements and criteria

### deliver spec create

`deliver spec create --title TITLE [--content TEXT] [--content-file PATH]`

A new spec with revision 1 as a draft. Give exactly one of `--content` and `--content-file`.

```sh
deliver spec create --title "Refund report" --content-file spec.md --json
```

### deliver spec draft-rev

`deliver spec draft-rev <SPEC> [--content TEXT] [--content-file PATH]`

The next revision as a draft, with copies of the requirements and criteria under new keys. Exactly one content flag.

A new draft copies the newest requirements and checks. It replaces any waiting draft. Approving the old draft returns `INVALID_TRANSITION` and names the replacement revision. Read it before asking for approval again.

```sh
deliver spec draft-rev SPEC-001 --content-file spec.md --json
```

### deliver spec list

`deliver spec list [--status STATUS] [--limit N] [--cursor C]`

Shows the newest revision of each spec and how many requirements are proven. In JSON, `reqs` gives each key, title and proof. `proven` gives `done` and `total`.

```sh
deliver spec list --json
```

### deliver spec show

`deliver spec show <SPEC> [--rev N]`

One revision with requirements and criteria. Without `--rev` the newest, even a draft.

Each requirement and check has `proof`. A check is `PROVEN` when no open task carries it and the newest delivery for it holds a pass or the requested human approval. It is `FAILED` if an open task's latest result for its current version failed. Otherwise it has `NO_PROOF`. Canceled and rejected tasks do not count. Accepting incomplete work leaves only the passed checks proven.

A requirement needs at least one check and all must be proven. One failed check makes it fail. Changing a check or its requirement text calls for new proof. Drafts always show `NO_PROOF`. Their `approved` field gives the approved revision and its `proven` counts, or null.

```sh
deliver spec show SPEC-001 --rev 1 --json
```

### deliver spec approve

`deliver spec approve <SPEC> --rev N --confirm [--note TEXT]`

For a person to decide. Freezes the revision. `data.drifted_tasks` lists the open tasks affected by the changes.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is not a draft.

```sh
deliver spec approve SPEC-001 --rev 1 --actor owner-1 \
  --note 'Owner said: "Approve SPEC-001 rev 1."' --confirm --json
```

### deliver req add

`deliver req add <SPEC> --rev N --title TITLE --body TEXT`

Adds a requirement to a draft.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
deliver req add SPEC-001 --rev 1 --title "Currency" --body "Amounts are in EUR." --json
```

### deliver req remove

`deliver req remove <SPEC> --rev N <REQ> --confirm`

Removes a requirement and its criteria from a draft. Ask the person first.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
# Owner said: "Remove REQ-001 from SPEC-001 rev 1."
deliver req remove SPEC-001 --rev 1 REQ-001 --actor owner-1 --confirm --json
```

### deliver req list

`deliver req list <SPEC> [--rev N]`

Requirements of a revision, with their criteria.

```sh
deliver req list SPEC-001 --rev 1 --json
```

### deliver ac add

`deliver ac add <REQ> [--kind KIND] --description TEXT`

The default is PROOF. Choose HUMAN for owner approval.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
deliver ac add REQ-001 --description "Answer is complete" --json
```

### deliver ac list

`deliver ac list --spec SPEC [--rev N] [--req REQ]`

Criteria of a revision.

```sh
deliver ac list --spec SPEC-001 --rev 1 --json
```

## Tasks

### deliver task create

`deliver task create --spec SPEC --rev N --title TITLE --criteria AC,AC [--target URI] [--description TEXT]`

Creates an OPEN task on the approved revision.

Errors: `SPEC_NOT_APPROVED` the revision is a draft or was replaced.

```sh
deliver task create --spec SPEC-001 --rev 1 --title "Write the report" --criteria AC-001 --json
```

### deliver task list

`deliver task list [--state STATE] [--spec SPEC] [--limit N] [--cursor C]`

Filter by OPEN, NEEDS_ATTENTION, DELIVERED, CANCELED or REJECTED.

```sh
deliver task list --state OPEN --json
```

### deliver task show

`deliver task show <TASK>`

Read `submitted_by`, `needs_new_work` and `checks`. Each result names the sender in `attestor`. The flag `by_worker` compares that name with `submitted_by`. Anyone can supply a name. A match does not block delivery.

```sh
deliver task show TASK-001 --json
```

### deliver task submit

`deliver task submit <TASK> --artifact-uri URI --artifact-hash HEX [--text-file PATH] [--note TEXT]`

A new submission clears the previous results.

Errors: `INVALID_TRANSITION` waiting for a person, or finished; `ARTIFACT_HASH_MISMATCH` the text file has another hash.

```sh
deliver task submit TASK-001 --artifact-uri report.md --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --json
```

### deliver task accept

`deliver task accept <TASK> --comment TEXT --confirm`

Accept work despite missing or failed proof. Only on explicit owner instruction.

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION` without work, after drift or when only approval is missing.

```sh
deliver task accept TASK-001 --actor owner-1 --comment 'Owner said: "Accept TASK-001 because this case is outside scope."' --confirm --json
```

### deliver task cancel

`deliver task cancel <TASK> --reason TEXT --confirm`

For a person to decide. Ends the task.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the task is finished.

```sh
deliver task cancel TASK-001 --actor owner-1 \
  --reason 'Owner said: "Cancel TASK-001, not needed."' --confirm --json
```

## Evidence and decisions

### deliver attest

`deliver attest <TASK> --criterion AC --artifact-hash HEX --status STATUS [--summary TEXT] [--evidence-uri URI] [--attestor NAME]`

Record PASS or FAIL.

Errors: `ARTIFACT_HASH_MISMATCH` the task has another hash; `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```sh
deliver attest TASK-001 --criterion AC-001 --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --status PASS --summary "12 tests passed" --json
```

### deliver attest list

`deliver attest list <TASK> [--include-voided] [--limit N] [--cursor C]`

Receipts of a task.

```sh
deliver attest list TASK-001 --include-voided --json
```

### deliver attention list

The first page with open or unfiltered items includes `plans`, the drafts with at least one check. Later pages and resolved lists return an empty `plans` array.

`deliver attention list [--status STATUS] [--limit N] [--cursor C]`

Status: `OPEN` or `RESOLVED`.

```sh
deliver attention list --status OPEN --json
```

### deliver attention show

`deliver attention show <ATN>`

Reasons, task, receipts and the comment of the person.

```sh
deliver attention show ATN-001 --json
```

### deliver attention resolve

`deliver attention resolve <ATN> --decision DECISION --confirm [--comment TEXT] [--to-rev N] [--criteria AC,AC]`

Choose APPROVE, REQUEST_REVISION, REJECT, REPIN_SPEC or CANCEL. A revision request needs a comment.

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is resolved already; `INVALID_TRANSITION` the reasons do not allow this decision.

```sh
deliver attention resolve ATN-001 --decision APPROVE --actor owner-1 \
  --comment 'Owner said: "Approve ATN-001."' --confirm --json
```

### deliver grant list

`deliver grant list [--task TASK] [--limit N] [--cursor C]`

Grants of the project.

```sh
deliver grant list --task TASK-001 --json
```

### deliver grant show

`deliver grant show <GRT>`

One grant. `mode` is `AUTO`, `HUMAN_APPROVED` or `HUMAN_OVERRIDE`.

```sh
deliver grant show GRT-001 --json
```

### deliver grant verify

`deliver grant verify [GRT] [--all]`

Checks that no grant was changed. Default: all.

Errors: `CONFLICT` there is no such grant, or the chain is broken at `error.details.grant_key`.

```sh
deliver grant verify --all --json
```

## Webhooks, events and export

### deliver webhook add

`deliver webhook add --url URL --events TYPE,TYPE --secret env:NAME`

`https` only. `--events` takes event types or `*`.

```sh
deliver webhook add --url https://hooks.example.com/deliver --events task.delivered --secret env:HOOK_SECRET --json
```

### deliver webhook list

`deliver webhook list [--limit N] [--cursor C]`

Webhooks of the project, with `enabled`.

```sh
deliver webhook list --json
```

### deliver webhook remove

`deliver webhook remove <WH> --confirm`

For a person to decide. Turns the webhook off.

Errors: `CONFIRM_REQUIRED`.

```sh
# Owner said: "Remove webhook WH-001."
deliver webhook remove WH-001 --actor owner-1 --confirm --json
```

### deliver webhook outbox

`deliver webhook outbox [--status STATUS] [--limit N] [--cursor C]`

Status: `PENDING`, `DELIVERING`, `SENT` or `DEAD`.

```sh
deliver webhook outbox --status DEAD --json
```

### deliver webhook flush

`deliver webhook flush [--retry-dead]`

Sends waiting rows now.

```sh
deliver webhook flush --json
```

### deliver events

`deliver events [--since EVENT] [--limit N] [--cursor C] [--follow]`

Events, oldest first. `--follow` does not end.

```sh
deliver events --limit 20 --json
```

### deliver export

`deliver export --format FORMAT [--spec SPEC] [--out DIR]`

A report in `markdown`, to standard output or as a file in a folder.

```sh
deliver export --format markdown --spec SPEC-001 --out report-folder --json
```
