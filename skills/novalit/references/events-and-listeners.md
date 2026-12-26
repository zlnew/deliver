# Events and listeners

An event says that something happened in a project. A listener runs a command for each event you choose.

## Contents

- [Read events](#read-events)
- [Follow events](#follow-events)
- [Event types](#event-types)
- [Run a listener](#run-a-listener)
- [Send with curl](#send-with-curl)
- [Send to ntfy](#send-to-ntfy)
- [Inspect and retry](#inspect-and-retry)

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

When a person gives words with a decision or answer, the payload includes them in `comment`. Choose who receives these events with care. An event never contains light: for `attestation.submitted`, `entity_key` is the result, and `novalit light` reads it.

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

The last three types are for old records only. You can still read them.

## Run a listener

Choose one project, a name and the events to hear. Use letters from A to Z, digits, periods, underscores and hyphens in the name. Run the listener in its own terminal, locally or with `--server`. The first start skips history. Only one process can hold that name in this project. A killed process frees its place after about 15 seconds. After sleep or a server restart, a running listener reconnects and sends any waiting result unless someone took over or forgot its name.

Everything after `--` runs directly. The command receives one JSON object on standard input, including `event_id`, `project`, `type`, `entity_key`, `actor`, `source`, `payload` and `created_at`. Treat the text as data. The command runs without `NOVALIT_TOKEN`. NovaLit discards its output. Keep secrets out of arguments. A crash can repeat an event, so use its id to avoid doing work twice.

## Send with curl

Get permission before sending project data. Set `ADDRESS` to the receiver URL. To sign a request, replace curl with a script that signs the exact input bytes and sends them with the signature your receiver expects.

```sh
novalit listen --project example --name messages --on spec.drafted -- curl -fsS -H 'Content-Type: application/json' --data-binary @- "$ADDRESS"
```

## Send to ntfy

Set `TOPIC` to your private topic URL, including the topic name. This posts the event as a text message.

```sh
novalit listen --project example --name phone --on spec.drafted -- curl -fsS -H 'Content-Type: text/plain' --data-binary @- "$TOPIC"
```

## Inspect and retry

A failed command or a timeout after 60 seconds holds later events back. The listener tries again after 5 seconds, 30 seconds, 2 minutes and 10 minutes. Then it records the loss and moves on.

Use `novalit listener list`. LISTENING waits for events, TRYING retries one, AWAY is not running. STOPPED reached the hourly limit and waits for `listener retry`; a restart does not change that. The default limit is 30 events. Set a different positive number with `--limit`.

Check for a loop before running `novalit listener retry phone`. It clears the count and asks the running listener or its next start to retry losses with its own command. Use `novalit listener forget phone` only when it is away and you want to discard its place and losses.
