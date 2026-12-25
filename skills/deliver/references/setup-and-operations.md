# Setup and operations

## Contents

- [First setup](#first-setup)
- [A small flow](#a-small-flow)
- [Settings](#settings)
- [Check health](#check-health)
- [Run a server](#run-a-server)
- [Use a server](#use-a-server)
- [Connect over MCP](#connect-over-mcp)
- [Back up and restore](#back-up-and-restore)
- [Upgrade the schema](#upgrade-the-schema)

## First setup

```sh
deliver init --json
deliver project create example --name "Example" --json
deliver doctor --json
```

`init` creates the database or brings it to the schema of this binary. It is safe to repeat. `data.db` is the file it used.

## A small flow

With the owner's approval, save this JSON with `deliver flow set`. The worker makes the artifact, a caller runs the check, and a different reviewer checks the spec. Both can send work back. The reviewer reports flags. Either flag brings in a second reviewer. Only `database` asks the owner for approval.

```json
{
  "start": "work",
  "flags": {
    "database": {"means":"The report changes stored data.","ask":true},
    "estimate": {"means":"The report includes an estimate.","ask":false}
  },
  "steps": {
    "work": {"do":"Write the report.","minutes":30,"makes":"artifact","next":{"ok":"check"}},
    "check": {"run":"check","minutes":5,"proves":["DETERMINISTIC"],"good":"ok","next":{"ok":"review","bad":"work"}},
    "review": {"do":"Compare with the spec and check for flags.","flags":true,"not":["work"],"minutes":15,"proves":["SPEC"],"good":"ok","next":{"ok":"second","bad":"work"}},
    "second": {"do":"Check the flagged findings.","minutes":15,"not":["work","review"],"when":"flagged","else":"decide","next":{"ok":"decide","bad":"work"}}
  }
}
```

## Settings

A flag beats its own variable.

| Variable | Flag | Meaning |
|---|---|---|
| `DELIVER_DB` | `--db` | Database file. Default: `deliver/deliver.db` in the user data folder. |
| `DELIVER_SERVER` | `--server` | Send every command to this server, not to a file. |
| `DELIVER_TOKEN` | `--token` | Token of the server. Use the variable: flags show up in process lists and shell history. |
| `DELIVER_PROJECT` | `--project` | Project name (slug). |
| `DELIVER_JSON` | `--json` | JSON answers. |
| `DELIVER_ACTOR` | `--actor` | Name in the history. Default: the login name. |
| `DELIVER_PUBLIC_HOST` | `--public-host` | Host names of a trusted HTTPS proxy, only for `serve` and `mcp http`. |

- `DELIVER_SERVER` beats `DELIVER_DB`. The flag `--db` together with a server, from `--server` or from `DELIVER_SERVER`, is a `VALIDATION_ERROR`. To use a file, unset `DELIVER_SERVER`.
- `init`, `serve` and `mcp http` work on a file. They fail while `DELIVER_SERVER` is set.
- A command never falls back from a server to a file.

## Check health

```sh
deliver doctor --json
deliver grant verify --all --json
```

Good: `quick_check` is `ok`, `grant_chain_ok` is `true`, and `outbox.DEAD` is 0. If one of the first two is bad, stop all writes, keep the file as it is and tell the person. Do not try to repair it.

## Run a server

Use a server when several agents or a web page need the same database. It runs until it is stopped:

```sh
deliver serve --bind 127.0.0.1:7420
```

- The web page is at the same address. `--no-ui` turns it off.
- The server also sends webhooks. `--no-webhooks` turns that off.
- Any address other than loopback needs a token, and so does `--public-host`. Without a token, every program on this machine can use the server. The person sets `DELIVER_TOKEN` in the environment of the server.
- Ask the person before you start a server that others can reach.

## Use a server

With `DELIVER_TOKEN` set by the person:

```sh
export DELIVER_SERVER=http://127.0.0.1:7420
deliver task list --json
```

Everything works as with a file. `UNAUTHORIZED` means a wrong or missing token. `DAEMON_UNREACHABLE` means that no answer came, so a write may or may not have happened: see [troubleshooting](troubleshooting.md#daemon_unreachable).

## Connect over MCP

`deliver mcp stdio` serves the tools over standard input and output, for a tool that starts it itself. With `--server` it passes the calls on to a running server. With `--project` it allows that project only.

`deliver mcp http` serves them at `http://127.0.0.1:7421/mcp`, with the same token rule as `serve`.

How to register it differs per tool. `install.sh` in the Deliver repository prints the exact setting for `mcp stdio`; it does not change the settings of a tool. The person adds it.

## Back up and restore

Deliver has no backup command. You need the `sqlite3` program, which does not come with Deliver; if it is missing, ask the person to install it. Set `DELIVER_DB` to the file. This way is safe while Deliver runs; copying the file is not, because recent changes can still be in a second file next to it. Choose a new name for each backup: an existing file is overwritten.

```sh
sqlite3 "$DELIVER_DB" ".backup 'deliver-backup.db'"
deliver --db deliver-backup.db doctor --json
```

This does not change the database. A backup is not encrypted and holds all submitted text, so keep it as private as the original.

To restore, the person stops every Deliver process, moves the old file and its `-wal` and `-shm` files aside, and puts the backup in place. Run `doctor` afterwards.

## Upgrade the schema

The first command of a newer binary changes the schema of the file, `doctor` included. There is no way back: an older binary then fails with `INTERNAL_ERROR`. So the order is fixed:

1. Stop the server and every agent that uses the file.
2. Back up with the old state still in place, as above.
3. Install the new binary, then run:

```sh
deliver init --json
deliver doctor --json
```

4. Check `schema_version` and `quick_check`, then start the server again.

To go back, restore the backup and the old binary together.
