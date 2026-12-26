# Run a server

You need a server for the web page or when several agents or
computers use the same database. For one agent on one computer the commands and
`mcp stdio` work without it.

```sh
novalit serve
```

It prints `listening on http://127.0.0.1:7420` and runs until you stop it. Open
that address in a browser for the web page. Nobody has tried the page with a
screen reader yet. To see if the server is up:

```sh
curl http://127.0.0.1:7420/api/v1/health
```

The answer has `"data":{"ok":true}`.

The page has [its own words](../README.md#how-it-works), such as star for a plan. On a
phone it looks like this, here with an example project:

<img src="images/phone.webp" width="300" alt="The first page of NovaLit on a phone, with an example project: 6 of 12 planets are lit, 1 thing waits for your eyes, a map of stars around a black hole, and that one thing.">

To start it as a systemd service, see `--service` in [install](install.md).

## Use the server from commands

```sh
export NOVALIT_SERVER=http://127.0.0.1:7420
novalit project list
```

`serve` itself works on a file, so do not set `NOVALIT_SERVER` for it.

## Tokens

Without a token, every program on this computer can use the server. Set the same
`NOVALIT_TOKEN` for the server and for the commands. Requests without it are then
refused; only the web page itself and the health check stay open. The flag
`--token` works too, but it is visible in the list of processes.

`--bind <address>` listens on another address. Any address that other computers can
reach needs a token, or the server does not start.

## Behind Tailscale serve or another TLS proxy

Keep NovaLit on this computer only, and let the proxy keep the `Host` of the
client. With `NOVALIT_TOKEN` set, run these in two terminals:

```sh
novalit serve --public-host example-host.tailnet.ts.net
tailscale serve --bg --https=443 http://127.0.0.1:7420
```

Use the exact public host: no port for HTTPS on 443, else with the port, for
example `example-host.tailnet.ts.net:8443`. For more hosts, repeat the flag or
separate them with commas in `NOVALIT_PUBLIC_HOST`. If you use the flag, NovaLit
ignores the variable. Empty or malformed hosts, and hosts that start with `-`, are
refused. `--public-host` always needs a token. The address in the browser must be
the public HTTPS address. Forwarded headers never give access.

## MCP over HTTP

```sh
novalit mcp http
```

This serves `http://127.0.0.1:7421/mcp`, with the same rules for `--bind`, tokens
and `--public-host`. A tool that starts NovaLit itself uses `novalit mcp stdio`.

## Proposals and questions over REST

Start each path below with `/api/v1/projects/{slug}`. Send JSON with `POST`.

| Path | Example body |
|---|---|
| `/specs/{key}/revisions/{rev}/propose` | `{}` |
| `/specs/{key}/revisions/{rev}/decide` | `{"decision":"REQUEST_REVISION","comment":"Include refunds.","confirm":true}` |
| `/specs/{key}/revisions/{rev}/approve` | `{"note":"Reviewed.","confirm":true}` |
| `/tasks/{key}/ask` | `{"question":"Include refunds?"}` |
| `/tasks/{key}/answer` | `{"answer":"Yes.","confirm":true}` |

Use `REJECT` to close a proposed revision. Both decisions need a comment.
Comments, questions and answers must contain more than spaces and fit in 2000 characters.
Only confirm a decision the person made.

The first page of `GET /attention?status=OPEN` includes proposed revisions in
`plans` and open questions in `questions`. Read `proposal` on a draft to see
its state, who last changed that state, when and their words. On an approved
or superseded revision this field is null. Read `questions` on the task for
the full history, oldest first. An open question blocks completion.
Answering it leaves any separate review or change of plan for you to decide.

## Listeners over REST

Use the same project prefix. Start the listener in a terminal. Its command
stays there. The server only stores its place and handles requests.

| Request | Result |
|---|---|
| `GET /listeners` | `data.listeners` lists names, event types, state, start time (or since when it is away), hourly limit, last event, backlog and losses. An event has the title of its task or plan. A lost pulse that will be tried again counts as backlog. |
| `POST /listeners/{name}/again` | Reset the hourly count and ask the listener to retry lost pulses. |
| `DELETE /listeners/{name}` | Forget the name, place and losses. A live lease returns a conflict. |

The last two requests need no body. A retry waits for the running listener or
its next start. See the [listener guide](../skills/novalit/references/events-and-listeners.md).

## Light for a result

Light is what somebody really saw, such as the output of a test or a screenshot.
When you POST to `/api/v1/projects/{slug}/tasks/{task_key}/attestations`,
include `"light":{"text":"2 + 3 = 5"}` or `"light":{"picture_base64":"…"}`
with the other fields. A PASS needs one. A FAIL can omit it. Use UTF-8 text
without NUL up to 262,144 bytes or a PNG, JPEG or WebP picture up to 524,288
bytes before Base64 encoding. The whole request must fit in 1 MB. Look for secrets
before you send it: NovaLit keeps the copy unchanged, and it can not be taken out
later. NovaLit never opens `evidence_uri`.

Results and check results show `light` with `kind`, `sha256` and `size_bytes`,
or `null` when there is no copy. Download the original bytes with
`GET /api/v1/projects/{slug}/results/{att_key}/light` using the same login.
On the page, open it from the result: on a task, or inside a requirement of a plan.
Old result keys still work after a new submission. Exports include the
SHA-256 hash. Events never contain the copy.
