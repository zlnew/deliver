# Worker flow

## Contents

- [Projects with a flow](#projects-with-a-flow)
- [Projects without a flow](#projects-without-a-flow)
- [1. Read the task and its spec](#1-read-the-task-and-its-spec)
- [2. Claim it](#2-claim-it)
- [3. Do the work and hash the file](#3-do-the-work-and-hash-the-file)
- [4. Submit](#4-submit)
- [5. Wait for the gate](#5-wait-for-the-gate)
- [When the spec is unclear](#when-the-spec-is-unclear)
- [When a person asks for changes](#when-a-person-asks-for-changes)

## Projects with a flow

Use `deliver next` or `step_next` with your own name. List only scripts you can run. If nothing is free, read `waiting`. Leave a held step to its holder. Never review your own work under another name.

Read the goal, spec, criteria, notes, instructions and allowed answers. Keep `take` private. Do the work before `until`. Deliver runs nothing. Report progress with `beat` or `step_beat`. For a script, send a beat more often than once a minute, within the step's time limit.

Use `done` or `step_done` with the same name and token. Include the artifact for successful work. Explain failures or questions in a note. Failed checks can send work back. When tries run out, a person decides what to do. Deliver makes the final decision.

If `next` gives you `allowed_flags`, check the work against each name and meaning. When your answer moves on, report each finding with `--flag "database=It adds a table"`. Repeat the name to add another reason. If you found nothing, say so with `--no-flags`. For MCP or REST send `flags` as a list such as `[{"name":"database","because":["It adds a table"]}]` or `[]`. Omit the report on a retry, a question for a person or a step without this list.

Each report replaces the previous one. New work clears it even if the bytes are identical. Deliver cannot prove that somebody looked well.

- `TAKEN_BY_OTHER` means stop and ask for another step.
- `TIME_IS_UP` means discard the old token and ask again.
- `ANSWER_NOT_ALLOWED` means choose from `answers` and retry while you hold the step.

## Projects without a flow

You do one task. You finish when Deliver says `DELIVERED`, or when a person takes over.

Copy this list and tick it off:

```text
[ ] 1. Read the task and its spec
[ ] 2. Claim it
[ ] 3. Do the work and hash the file
[ ] 4. Submit
[ ] 5. Wait for the gate
```

## 1. Read the task and its spec

```sh
deliver task show TASK-001 --json
deliver spec show SPEC-001 --rev 1 --json
```

Take `spec_key` and `rev` from the task and always pass `--rev`. Without it you get the newest revision, which can be an unapproved draft.

Read `data.criteria`: these are the checks your work must pass. Is something unclear now? Tell the person before you claim.

## 2. Claim it

```sh
deliver task claim TASK-001 --agent worker-1 --actor worker-1 --idempotency-key task-001-claim --json
```

The task must be `DISPATCHED`. `CONFLICT` means that somebody has claimed it: choose another task. Your own name in `--actor` is right for what you do yourself, such as claim, submit or flag a spec as unclear.

## 3. Do the work and hash the file

Do the work in your own files. Then hash the final bytes:

```sh
sha256sum report.md | cut -d ' ' -f 1
```

If `sha256sum` is missing, `shasum -a 256` prints the same value. Any later change, even one space, gives a new hash.

If the result is more than one file, submit one file that stands for all of them, for example an archive or a list of file hashes.

## 4. Submit

Compute the hash in the same command, so it cannot be out of date:

```sh
deliver task submit TASK-001 \
  --artifact-uri report.md \
  --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" \
  --note "Report with totals per month" \
  --actor worker-1 \
  --idempotency-key task-001-submit-1 --json
```

- `--artifact-uri` tells others where the file is. Deliver does not open it.
- `--text-file report.md` also stores a copy that reviewers can read: UTF-8, at most 256 KiB, the same bytes as the hash. It stays for good once the task is finished, so never use it for a file with secrets.
- You may submit again until the task needs attention or is finished. A different hash voids the receipts for the old one, so tell the evaluator.

## 5. Wait for the gate

```sh
deliver task show TASK-001 --json
```

| `data.state` | What you do |
|---|---|
| `SUBMITTED`, `EVALUATING` | Wait. Checks are missing; `data.missing_gates` lists them. Do not check your own work unless the person asked for that. |
| `NEEDS_ATTENTION` | Stop and tell the person which item is open. Submitting is refused now. |
| `IN_PROGRESS` | A person asked for changes. See below. |
| `DELIVERED` | Done. Report the task key and the grant key. |
| `REJECTED`, `CANCELED` | Stop. This task accepts nothing more. |

## When the spec is unclear

Do not pick a meaning yourself. Say what is unclear and which answers are possible:

```sh
deliver task flag-ambiguity TASK-001 --actor worker-1 --reason "REQ-001 says 30 days. Calendar days or working days?" --json
```

The task goes to `NEEDS_ATTENTION` at once and waits for a person. If the work is done but rests on a guess, submit it with `--ambiguity --note "<your guess>"`. That also asks a person first.

## When a person asks for changes

The task is `IN_PROGRESS` again and still yours. The request is the `comment` on the resolved item:

```sh
deliver attention list --status RESOLVED --json
deliver attention show ATN-001 --json
```

Change the file, then go back to step 3. Use a new idempotency key: this is a new submission, not a retry.
