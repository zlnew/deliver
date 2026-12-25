# CLI reference

Angle brackets mark a key you must give, square brackets something you may leave out. Examples use the keys of a small project named `example`; take yours from the answers.

## Contents

- [For every command](#for-every-command)
- [Setup](#setup)
- [Projects](#projects)
- [Steps](#steps)
- [References](#references)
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

## Steps

A project can have a flow: its steps, in versions that never change. Identify yourself by name for each step. Keep the take token private.

### deliver next

`deliver next [--can NAME]... [--wait MINUTES]`

Read `flags` for the current report and `allowed_flags` for the names and meanings to check on a reporting step. Set `--actor` or `DELIVER_ACTOR`. List only scripts you can run. If nothing is free, `task_key` is null and `waiting` tells you why. Wait 0 to 240 minutes (default 0). Omit the idempotency key when using `--wait`.

```sh
deliver next --actor worker-1 --can check --json
```

### deliver beat

`deliver beat <TASK> --take T [--says TEXT]`

Use the private `take` from the last step as `$TAKE`. Send up to 200 characters.

```sh
deliver beat TASK-001 --actor worker-1 --take "$TAKE" --says "Writing"
```

### deliver done

`deliver done <TASK> <ANSWER> --take T [--note TEXT] [--flag NAME=REASON]... [--no-flags] [--artifact-uri U --artifact-hash H [--text-file F]]`

On a step that checks flags, report findings with repeated `--flag` options or say `--no-flags` if none. Never combine them. Omit both for a question, retry or step that does not check flags.

Use an allowed answer and the same actor and token. Include the artifact when the step makes one. Optional text stays with the task. Never include secrets.

```sh
deliver done TASK-001 ok --actor worker-1 --take "$TAKE" --artifact-uri report.md --artifact-hash "$(cat report.sha256)"
```

### deliver flow set

`deliver flow set --file PATH`

For the owner to decide: the steps say who checks work and when the owner is asked. Checks the JSON file and saves it as a new version. The same steps as the newest version save nothing: `data.saved` is `false`.

| Field of a step | Meaning |
|---|---|
| `do` or `run` | Text for an agent, or the name of a script. Never a command. |
| `minutes`, `tries` | Time for one try (1 to 1440), and how many tries (1 to 20, default 3) |
| `makes` | `artifact`: this step hands in the work |
| `next` | For each answer the next step, `person` for a question, or `decide` for the decision |
| `not` | Steps. Who took one of them cannot take this one. |
| `proves`, `good` | `SPEC` or `DETERMINISTIC`, and the answer that means passed |
| `flags` | `true`: this step looks for flags in the work |
| `when`, `else` | `flagged`: only for work with a flag. Otherwise go on at `else`. |

`flags` next to the steps lists the names, each with `means` (one sentence for the owner) and `ask` (does the owner want to be asked).

A refused flow is a `VALIDATION_ERROR` with a reason in `error.details.reason` and the step or flag in `error.details.at`:

| Reason | Meaning |
|---|---|
| `SHAPE` | An unknown field, or a value outside its limits |
| `NAME` | Names use lowercase letters, digits and hyphens. `decide`, `person` and `end` are taken. |
| `UNKNOWN` | It points to a step, answer or flag that is not there |
| `UNREACHABLE` | No step leads to this one |
| `DEAD_END` | This step never leads to the decision |
| `NO_WORK` | Checking or deciding would come before there is work |
| `NOBODY_LOOKED` | Flags are used before somebody looked for them in the newest work |

```sh
deliver flow set --file flow.json --json
```

### deliver flow show

`deliver flow show [--version N]`

The steps in `data.body`, and who saved which version in `data.versions`.

```sh
deliver flow show --json
```

## References

### deliver ref add

`deliver ref add --title TITLE --version V [--uri URI] [--file PATH] [--sha256 HEX] [--text TEXT] [--text-file PATH] [--truncate]`

Records a source document. Give `--file` or `--sha256`; with both they must match. `--text` or `--text-file` stores up to 256 KiB for search; `--truncate` cuts longer text. The same bytes again return the first reference with `created: false`.

Errors: `ARTIFACT_HASH_MISMATCH` file and hash differ.

```sh
deliver ref add --title "Refund policy" --version v1 --file policy.md --text-file policy.md --json
```

### deliver ref list

`deliver ref list [--query TEXT] [--limit N] [--cursor C]`

`--query` finds whole words in title and text.

```sh
deliver ref list --query policy --json
```

### deliver ref show

`deliver ref show <REF>`

One reference.

```sh
deliver ref show REF-001 --json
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

Errors: `CONFLICT` a draft is open already.

```sh
deliver spec draft-rev SPEC-001 --content-file spec.md --json
```

### deliver spec list

`deliver spec list [--status STATUS] [--limit N] [--cursor C]`

Shows the newest revision of each spec.

```sh
deliver spec list --json
```

### deliver spec show

`deliver spec show <SPEC> [--rev N]`

One revision with requirements and criteria. Without `--rev` the newest, even a draft.

```sh
deliver spec show SPEC-001 --rev 1 --json
```

### deliver spec approve

`deliver spec approve <SPEC> --rev N --confirm [--note TEXT]`

For a person to decide. Freezes the revision. `data.drifted_tasks` lists open tasks on older ones.

Errors: `CONFIRM_REQUIRED`; `INVALID_TRANSITION` the revision is not a draft.

```sh
deliver spec approve SPEC-001 --rev 1 --actor owner-1 \
  --note 'Owner said: "Approve SPEC-001 rev 1."' --confirm --json
```

### deliver req add

`deliver req add <SPEC> --rev N --title TITLE --body TEXT [--refs REF,REF]`

Adds a requirement to a draft.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
deliver req add SPEC-001 --rev 1 --title "Currency" --body "Amounts are in EUR." --refs REF-001 --json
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

`deliver ac add <REQ> --kind KIND --description TEXT [--threshold X] [--borderline-min X] [--rule-json JSON]`

Adds a criterion to a draft. Kinds: `SPEC`, `DETERMINISTIC`, `EVAL`, `HUMAN`. `EVAL` needs `--threshold`; the others refuse it. `--rule-json` is stored, not run.

Errors: `INVALID_TRANSITION` the revision is approved, or was replaced by a newer one.

```sh
deliver ac add REQ-001 --kind EVAL --description "Answer quality" --threshold 0.8 --borderline-min 0.6 --json
```

### deliver ac list

`deliver ac list --spec SPEC [--rev N] [--req REQ]`

Criteria of a revision.

```sh
deliver ac list --spec SPEC-001 --rev 1 --json
```

## Tasks

### deliver task create

`deliver task create --spec SPEC --rev N --title TITLE --risk RISK --criteria AC,AC [--target URI] [--depends-on TASK,TASK] [--description TEXT]`

A task as `DRAFT`, pinned to the newest approved revision. Risk: `low`, `medium` or `high`.

Errors: `SPEC_NOT_APPROVED` the revision is a draft or was replaced.

```sh
deliver task create --spec SPEC-001 --rev 1 --title "Write the report" --risk low --criteria AC-001 --json
```

### deliver task list

`deliver task list [--state STATE] [--risk RISK] [--spec SPEC] [--limit N] [--cursor C]`

Tasks in the project.

```sh
deliver task list --state IN_PROGRESS --json
```

### deliver task show

`deliver task show <TASK>`

The task shows `flags` as null before a report, an empty list for nothing found, or entries with `name`, `because`, `means` and `ask`. It also shows `flow_version`, `step`, `holder` and the last 50 ended `steps`. It also shows state, pinned criteria, receipts, open attention item and grant. `missing_gates` lists the open criteria. `gates` has one value per kind: `NONE`, `WAIT`, `PASS`, `BORDERLINE`, `FAIL`, `VOID`, `SIGN` (a person must sign) or `CLEAR` (signed).

```sh
deliver task show TASK-001 --json
```

### deliver task ready

`deliver task ready <TASK>`

`DRAFT` to `READY`.

Errors: `DEPENDENCY_UNMET` it waits for another task; `INVALID_TRANSITION` it is not a draft.

```sh
deliver task ready TASK-001 --json
```

### deliver task dispatch

`deliver task dispatch <TASK>...`

`READY` to `DISPATCHED`, for one or more tasks. Exits with 0 even if some were blocked: read `data.blocked`.

```sh
deliver task dispatch TASK-001 --json
```

### deliver dispatch

`deliver dispatch <TASK>...`

Short form of `task dispatch`.

```sh
deliver dispatch TASK-001 --json
```

### deliver task claim

`deliver task claim <TASK> [--agent NAME]`

`DISPATCHED` to `IN_PROGRESS`. The default name is the actor.

Errors: `CONFLICT` it is claimed already; `INVALID_TRANSITION` it is not dispatched.

```sh
deliver task claim TASK-001 --agent worker-1 --json
```

### deliver task submit

`deliver task submit <TASK> --artifact-uri URI --artifact-hash HEX [--text-file PATH] [--ambiguity] [--note TEXT]`

Binds a file to the task. `--ambiguity` needs `--note` and sends the task to a person.

Errors: `INVALID_TRANSITION` not claimed, waiting for a person, or finished; `ARTIFACT_HASH_MISMATCH` the text file has another hash.

```sh
deliver task submit TASK-001 --artifact-uri report.md --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --json
```

### deliver task flag-ambiguity

`deliver task flag-ambiguity <TASK> --reason TEXT`

Stops the task and asks a person what the spec means.

Errors: `INVALID_TRANSITION` the task is not claimed, or waits for a person already.

```sh
deliver task flag-ambiguity TASK-001 --reason "Which currency?" --json
```

### deliver task evaluate

`deliver task evaluate <TASK>`

Decides now with the receipts there are. Missing ones count against the task.

Errors: `INVALID_TRANSITION` nothing is submitted, a person must decide, or the task is already finished.

```sh
deliver task evaluate TASK-001 --json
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

`deliver attest <TASK> --criterion AC --artifact-hash HEX --status STATUS [--score X] [--summary TEXT] [--evidence-uri URI] [--attestor NAME]`

Records a check result: `PASS`, `FAIL` or `BORDERLINE`.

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

`deliver attention resolve <ATN> --decision DECISION --confirm [--override] [--comment TEXT] [--to-rev N] [--criteria AC,AC]`

For a person to decide: `APPROVE`, `REQUEST_REVISION`, `REJECT`, `REPIN_SPEC` or `CANCEL`. `--override` goes with `APPROVE` and needs `--comment`. `REPIN_SPEC` needs `--to-rev` and `--criteria`.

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
