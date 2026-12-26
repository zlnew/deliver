# CLI reference

Angle brackets mark a key you must give, square brackets something you may leave out. Examples use the keys of a small project named `example`; take yours from the answers.

## Contents

- [For every command](#for-every-command)
- [Setup](#setup)
- [Projects](#projects)
- [Specs, requirements and criteria](#specs-requirements-and-criteria)
- [Tasks](#tasks)
- [Evidence and decisions](#evidence-and-decisions)
- [Listeners, events and export](#listeners-events-and-export)

## For every command

| Flag | Variable | Meaning |
|---|---|---|
| `--json` | `NOVALIT_JSON` | JSON answer. Always use it. |
| `--project` | `NOVALIT_PROJECT` | The project. Needed by all commands that work on one. |
| `--db` | `NOVALIT_DB` | Database file |
| `--server` | `NOVALIT_SERVER` | Address of a running server, instead of a file |
| `--token` | `NOVALIT_TOKEN` | Token of the server. Use the variable, not the flag. |
| `--actor` | `NOVALIT_ACTOR` | Name written into the history. For a human decision, the owner's name; see [human decisions](human-decisions.md). |
| `--idempotency-key` | | For writes: 1 to 128 letters, digits, `.`, `_`, `:` or `-`. The same request with the same key runs once in 24 hours. |
| `--quiet`, `-q` | | Less text without `--json` |
| `--help`, `-h` | | Help for any command |
| `--version`, `-V` | | Version of the binary, only as `novalit --version` |

`NOVALIT_PUBLIC_HOST` belongs to `--public-host` of `serve` and `mcp http`.

An answer is `{"ok":true,"data":…,"meta":{"next_cursor":…}}`. Lists take `--limit` (1 to 200, default 50) and `--cursor`.

Every command can return `VALIDATION_ERROR` and `INTERNAL_ERROR`, with a key or project also `NOT_FOUND`, with a server also `UNAUTHORIZED` and `DAEMON_UNREACHABLE`. A write can also return `IDEMPOTENCY_CONFLICT`, and `CONFLICT` in an archived project. The lists below name only the others. What to do: [troubleshooting](troubleshooting.md).

## Setup

### novalit init

`novalit init [--from PATH]`

Creates or upgrades the database. Plain `init` is safe to repeat. `data.db` is the file.
With `--from`, it copies an old database and upgrades only the copy. Stop all writers first.
The destination must be a new file.

```sh
novalit init --json
```

### novalit doctor

`novalit doctor`

Schema version, integrity check, grant chain.

```sh
novalit doctor --json
```

### novalit serve

`novalit serve [--bind ADDR] [--no-ui] [--public-host HOST]`

REST API and web page. Runs until stopped. Default address: `127.0.0.1:7420`. `--public-host` can be repeated.

```sh
novalit serve --bind 127.0.0.1:7420
```

### novalit mcp stdio

`novalit mcp stdio`

MCP tools over standard input and output, for a program that starts it. `--project` limits it to one project.

```sh
novalit mcp stdio --project example
```

### novalit mcp http

`novalit mcp http [--bind ADDR] [--public-host HOST]`

MCP tools over HTTP at the path `/mcp`. Runs until stopped. Default address: `127.0.0.1:7421`.

```sh
novalit mcp http --bind 127.0.0.1:7421
```

## Projects

### novalit project create

`novalit project create <SLUG> --name NAME [--description TEXT]`

The slug uses lowercase letters, digits and hyphens.

Errors: `CONFLICT` the slug exists.

```sh
novalit project create example --name "Example" --json
```

### novalit project list

`novalit project list [--limit N] [--cursor C]`

Archived projects are left out.

```sh
novalit project list --json
```

### novalit project show

`novalit project show <SLUG>`

Number of tasks per state, drafts, open attention items and last grants.

```sh
novalit project show example --json
```

### novalit project archive

`novalit project archive <SLUG> --confirm`

For a person to decide. The project becomes read only, for good.

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is archived already.

```sh
# Owner said: "Archive project example."
novalit project archive example --actor owner-1 --confirm --json
```

## Specs, requirements and criteria

### novalit spec create

`novalit spec create --title TITLE [--content TEXT] [--content-file PATH]`

A new spec with revision 1 as a draft. Give exactly one of `--content` and `--content-file`.

```sh
novalit spec create --title "Refund report" --content-file spec.md --json
```

### novalit spec draft-rev

`novalit spec draft-rev <SPEC> [--content TEXT] [--content-file PATH]`

The next revision as a draft, with copies of the requirements and criteria under new keys. Exactly one content flag.

A new draft copies the newest requirements and checks. It replaces any waiting draft. Approving the old draft returns `INVALID_TRANSITION` and names the replacement revision. Read it before asking for approval again.

```sh
novalit spec draft-rev SPEC-001 --content-file spec.md --json
```

### novalit spec list

`novalit spec list [--status STATUS] [--limit N] [--cursor C]`

Shows the newest revision of each spec and how many requirements are proven. In JSON, `reqs` gives each key, title and proof. `proven` gives `done` and `total`.

```sh
novalit spec list --json
```

### novalit spec show

`novalit spec show <SPEC> [--rev N]`

One revision with requirements and criteria. Without `--rev` the newest, even a draft.

Each requirement and check has `proof`. A check is `PROVEN` when no open task carries it and the newest delivery for it holds a pass or the requested human approval. It is `FAILED` if an open task's latest result for its current version failed. Otherwise it has `NO_PROOF`. Canceled and rejected tasks do not count. Accepting incomplete work leaves only the passed checks proven.

A requirement needs at least one check and all must be proven. One failed check makes it fail. Changing a check or its requirement text calls for new proof. Drafts always show `NO_PROOF`. Their `approved` field gives the approved revision and its `proven` counts, or null.

```sh
novalit spec show SPEC-001 --rev 1 --json
```

### novalit spec propose

`novalit spec propose <SPEC> --rev N`

Ask for a decision. The draft needs at least one requirement and a check for each requirement. An edit ends the proposal. Propose the changed draft again when it is ready.

Errors: `INVALID_TRANSITION` for a proposal already waiting, a rejection or a closed revision.

```sh
novalit spec propose SPEC-001 --rev 1 --json
```

### novalit spec revise

`novalit spec revise <SPEC> --rev N --comment TEXT --confirm`

Ask for changes to a proposed revision. The draft shows `CHANGES` and the comment in `proposal.words`. Give a nonblank comment of up to 2000 characters.

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```sh
novalit spec revise SPEC-001 --rev 1 --actor owner-1 --comment 'Owner said: "Include the refund date."' --confirm --json
```

### novalit spec reject

`novalit spec reject <SPEC> --rev N --comment TEXT --confirm`

Reject a proposed revision with a nonblank comment of up to 2000 characters. The previous approval stays in force. Start a new revision to make further changes.

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```sh
novalit spec reject SPEC-001 --rev 1 --actor owner-1 --comment 'Owner said: "Keep the current policy."' --confirm --json
```

### novalit spec approve

`novalit spec approve <SPEC> --rev N --confirm [--note TEXT]`

For a person to decide. Freezes the revision. `data.drifted_tasks` lists the open tasks affected by the changes.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is not a draft.

```sh
novalit spec approve SPEC-001 --rev 1 --actor owner-1 \
  --note 'Owner said: "Approve SPEC-001 rev 1."' --confirm --json
```

### novalit req add

`novalit req add <SPEC> --rev N --title TITLE --body TEXT`

Adds a requirement to a draft.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
novalit req add SPEC-001 --rev 1 --title "Currency" --body "Amounts are in EUR." --json
```

### novalit req remove

`novalit req remove <SPEC> --rev N <REQ> --confirm`

Removes a requirement and its criteria from a draft. Ask the person first.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
# Owner said: "Remove REQ-001 from SPEC-001 rev 1."
novalit req remove SPEC-001 --rev 1 REQ-001 --actor owner-1 --confirm --json
```

### novalit req list

`novalit req list <SPEC> [--rev N]`

Requirements of a revision, with their criteria.

```sh
novalit req list SPEC-001 --rev 1 --json
```

### novalit ac add

`novalit ac add <REQ> [--kind KIND] --description TEXT`

The default is PROOF. Choose HUMAN for owner approval.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
novalit ac add REQ-001 --description "Answer is complete" --json
```

### novalit ac list

`novalit ac list --spec SPEC [--rev N] [--req REQ]`

Criteria of a revision.

```sh
novalit ac list --spec SPEC-001 --rev 1 --json
```

## Tasks

### novalit task create

`novalit task create --spec SPEC --rev N --title TITLE --criteria AC,AC [--target URI] [--description TEXT]`

Creates an OPEN task on the approved revision.

Errors: `SPEC_NOT_APPROVED` the revision is a draft or was replaced.

```sh
novalit task create --spec SPEC-001 --rev 1 --title "Write the report" --criteria AC-001 --json
```

### novalit task list

`novalit task list [--state STATE] [--spec SPEC] [--limit N] [--cursor C]`

Filter by OPEN, NEEDS_ATTENTION, DELIVERED, CANCELED or REJECTED.

```sh
novalit task list --state OPEN --json
```

### novalit task show

`novalit task show <TASK>`

Read `submitted_by`, `needs_new_work` and `checks`. Each result names the sender in `attestor`. The flag `by_worker` compares that name with `submitted_by`. Anyone can supply a name. A match does not block delivery.

```sh
novalit task show TASK-001 --json
```

### novalit task submit

`novalit task submit <TASK> --artifact-uri URI --artifact-hash HEX [--text-file PATH] [--note TEXT]`

A new submission clears the previous results.

Errors: `INVALID_TRANSITION` waiting for a person, or finished; `ARTIFACT_HASH_MISMATCH` the text file has another hash.

```sh
novalit task submit TASK-001 --artifact-uri report.md --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --json
```

### novalit task ask

`novalit task ask <TASK> --question TEXT`

Ask one question on an open task or one needing attention. A second one must wait for the answer. Work and results can still arrive. The task cannot finish until the person answers. Questions and answers each need nonblank text of up to 2000 characters.

Errors: `INVALID_TRANSITION`

```sh
novalit task ask TASK-001 --question 'Include refunds?' --json
```

### novalit task answer

`novalit task answer <TASK> --answer TEXT --confirm`

Answer the open question. NovaLit checks completion again. Read `questions` on the task for the history, oldest first.

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION`

```sh
novalit task answer TASK-001 --actor owner-1 --answer 'Owner said: "Include all refunds."' --confirm --json
```

### novalit task accept

`novalit task accept <TASK> --comment TEXT --confirm`

Accept work despite missing or failed proof. Only on explicit owner instruction.

Errors: `CONFIRM_REQUIRED`, `INVALID_TRANSITION` without work, after drift or when only approval is missing.

```sh
novalit task accept TASK-001 --actor owner-1 --comment 'Owner said: "Accept TASK-001 because this case is outside scope."' --confirm --json
```

### novalit task cancel

`novalit task cancel <TASK> --reason TEXT --confirm`

For a person to decide. Ends the task.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the task is finished.

```sh
novalit task cancel TASK-001 --actor owner-1 \
  --reason 'Owner said: "Cancel TASK-001, not needed."' --confirm --json
```

## Evidence and decisions

### novalit attest

`novalit attest <TASK> --criterion AC --artifact-hash HEX --status STATUS [--light PATH] [--summary TEXT] [--evidence-uri URI] [--attestor NAME]`

Light is what you really saw. A PASS needs it, a FAIL can omit it. Send UTF-8 text without NUL up to 256 KB or a PNG, JPEG or WebP picture up to 512 KB. Use `--light -` for a pipe. Look for secrets first: the copy stays with the result and cannot be taken out. The evidence URI only says where it came from.

Errors: `ARTIFACT_HASH_MISMATCH` the task has another hash; `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```sh
grep -c "Report" report.md > check.log
novalit attest TASK-001 --criterion AC-001 --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --status PASS --light check.log --summary "Found the title" --json
```

### novalit light

`novalit light <ATT> [--out FILE]`

Print the text or save the exact bytes to a new file. A picture needs `--out`. The terminal shows control characters safely. A pipe gets the original bytes, also with `--json`. `NOT_FOUND` can mean that the result came without light.

```sh
novalit light ATT-001
```

### novalit attest list

`novalit attest list <TASK> [--include-voided] [--limit N] [--cursor C]`

Receipts of a task.

```sh
novalit attest list TASK-001 --include-voided --json
```

### novalit attention list

`novalit attention list [--status STATUS] [--limit N] [--cursor C]`

Status: `OPEN` or `RESOLVED`. The first open or unfiltered page includes proposed revisions in `plans` and unanswered questions on active tasks in `questions`. Later pages and resolved lists return both arrays empty. The cursor pages through task attention items.

```sh
novalit attention list --status OPEN --json
```

### novalit attention show

`novalit attention show <ATN>`

Reasons, task, receipts and the comment of the person.

```sh
novalit attention show ATN-001 --json
```

### novalit attention resolve

`novalit attention resolve <ATN> --decision DECISION --confirm [--comment TEXT] [--to-rev N] [--criteria AC,AC]`

Choose APPROVE, REQUEST_REVISION, REJECT, REPIN_SPEC or CANCEL. A revision request needs a comment.

Errors: `CONFIRM_REQUIRED`; `CONFLICT` it is resolved already; `INVALID_TRANSITION` the reasons do not allow this decision.

```sh
novalit attention resolve ATN-001 --decision APPROVE --actor owner-1 \
  --comment 'Owner said: "Approve ATN-001."' --confirm --json
```

### novalit grant list

`novalit grant list [--task TASK] [--limit N] [--cursor C]`

Grants of the project.

```sh
novalit grant list --task TASK-001 --json
```

### novalit grant show

`novalit grant show <GRT>`

One grant. `mode` is `AUTO`, `HUMAN_APPROVED` or `HUMAN_OVERRIDE`.

```sh
novalit grant show GRT-001 --json
```

### novalit grant verify

`novalit grant verify [GRT] [--all]`

Checks that no grant was changed. Default: all.

Errors: `CONFLICT` there is no such grant, or the chain is broken at `error.details.grant_key`.

```sh
novalit grant verify --all --json
```

## Listeners, events and export

### novalit listen

`novalit listen --name NAME --on TYPE,TYPE [--limit N] -- COMMAND ARGS...`

Give a project. Runs until stopped. Runs the command once for each event, with the event as JSON on standard input. The first start skips history. After the limit, 30 events in one hour by default, it waits for `listener retry`. See [events and listeners](events-and-listeners.md).

```sh
novalit listen --project example --name phone --on spec.proposed,task.asked -- cat
```

### novalit listener list

`novalit listener list`

Shows this project's listeners, their state, last event, backlog and lost pulses.

```sh
novalit listener list --json
```

### novalit listener retry

`novalit listener retry <NAME>`

Ask the listener to resume and send lost pulses. If it is not running, it does this on its next start.

Errors: `NOT_FOUND` the name is unknown.

```sh
novalit listener retry phone --json
```

### novalit listener forget

`novalit listener forget <NAME>`

Deletes an absent listener, its place and lost pulses. A running one returns a conflict.

Errors: `NOT_FOUND` the name is unknown.

```sh
novalit listener forget phone --json
```

### novalit events

`novalit events [--since EVENT] [--limit N] [--cursor C] [--follow]`

Events, oldest first. `--follow` does not end.

```sh
novalit events --limit 20 --json
```

### novalit export

`novalit export --format FORMAT [--spec SPEC] [--out DIR]`

A report in `markdown`, to standard output or as a file in a folder.

```sh
novalit export --format markdown --spec SPEC-001 --out report-folder --json
```
