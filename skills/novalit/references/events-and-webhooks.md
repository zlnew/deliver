# Events and webhooks

Every write adds an event. Events are never changed or deleted. Webhooks send chosen events to another system.

## Contents

- [Read events](#read-events)
- [Follow events](#follow-events)
- [Event types](#event-types)
- [Add a webhook](#add-a-webhook)
- [What the receiver gets](#what-the-receiver-gets)
- [Inspect and retry](#inspect-and-retry)
- [Remove a webhook](#remove-a-webhook)

## Read events

```sh
novalit events --limit 50 --json
```

The oldest events come first. For the next page pass `meta.next_cursor` as `--cursor`; `null` means that there is no next page. Keep the last `event_id` you handled and start there next time with `--since`.

## Follow events

```sh
novalit events --follow --json
```

This prints one JSON object per line and does not end. Without `--since` it first repeats the whole history. To wait for one task, reading `novalit task show TASK-001 --json` now and then is simpler.

## Event types

When a person gives words with a decision or answer, the payload includes them in `comment`. Choose who receives these events with care.

| Type | When |
|---|---|
| `project.created` | A project was created |
| `project.archived` | A project was archived and is now read only |
| `spec.drafted` | A spec or a new draft revision was created, including a replacement draft |
| `spec.updated` | Requirements or criteria of a draft changed |
| `spec.proposed` | A draft is ready for a decision |
| `spec.revision_requested` | A person asked for changes |
| `spec.rejected` | A person rejected a proposal |
| `spec.proven` | Every requirement is proven for the first time on this approved revision |
| `spec.approved` | A revision was approved |
| `spec.drift_detected` | An open task is pinned to an older revision |
| `task.asked` | A task has a question |
| `task.answered` | A person answered the question |
| `task.created` | A task was created |
| `task.artifact_submitted` | An artifact was submitted |
| `task.artifact_changed` | The submitted hash is different from the one before |
| `task.delivered` | The task is finished, with a grant |
| `task.rejected` | A person rejected the task |
| `task.canceled` | The task was canceled |
| `attestation.submitted` | A receipt was recorded |
| `attestation.voided` | A receipt no longer counts |
| `attention.opened` | A person is needed |
| `attention.updated` | An open item got other reasons |
| `attention.resolved` | A person decided |
| `grant.issued` | A grant was written |
| `webhook.added` | A webhook was added |
| `webhook.removed` | A webhook was turned off |
| `webhook.flushed` | Somebody asked for sending now |

## Add a webhook

This sends project data to another system, so the person must agree to the address and the events.

```sh
novalit webhook add --url https://hooks.example.com/novalit \
  --events task.delivered,attention.opened --secret env:HOOK_SECRET --json
```

- The address must be `https`, without a query, a fragment or a login in it.
- `--events` is a list of the types above, or `*` for all.
- `--secret` is written `env:NAME`, as in `--secret env:HOOK_SECRET`. A bare name is refused with `VALIDATION_ERROR` (exit 2). Never put the secret itself there. The variable must be set in the process that sends: the server, or your shell for `webhook flush`.

## What the receiver gets

A POST with a JSON body and these headers:

| Header | Content |
|---|---|
| `X-NovaLit-Event` | The event type |
| `X-NovaLit-Delivery` | The id of this delivery |
| `X-NovaLit-Timestamp` | The time of sending |
| `X-NovaLit-Signature` | `sha256=` and the HMAC-SHA256 of timestamp, a dot, and the raw body, made with the secret |

The receiver must check the signature on the raw bytes, ignore a delivery it has seen, and accept any order: an event can arrive twice or late.

## Inspect and retry

```sh
novalit webhook outbox --status DEAD --json
novalit webhook flush --retry-dead --json
```

| Outbox status | Meaning |
|---|---|
| `PENDING` | Waiting, or waiting for the next try |
| `DELIVERING` | Being sent now |
| `SENT` | The receiver answered with success |
| `DEAD` | Six tries failed, or the webhook was removed |

After a failure NovaLit waits 5 seconds, 30 seconds, 2 minutes, 10 minutes and 1 hour. After the sixth failure the row is `DEAD`. `last_error` does not say why, so check the address, the certificate and that the secret variable is set. Then flush.

`webhook flush` sends waiting rows now; `--retry-dead` includes the dead ones. Nothing is sent by itself when no server runs.

## Remove a webhook

The person decides this. Removing turns the webhook off for good and marks its waiting rows as `DEAD`.

```sh
novalit webhook list --json
# Owner said: "Remove webhook WH-001."
novalit webhook remove WH-001 --actor owner-1 --confirm --json
```
