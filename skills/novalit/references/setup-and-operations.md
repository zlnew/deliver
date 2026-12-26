# Setup and operations

## Contents

- [First setup](#first-setup)
- [Settings](#settings)
- [Check health](#check-health)
- [Run a server](#run-a-server)
- [Use a server](#use-a-server)
- [Connect over MCP](#connect-over-mcp)
- [Back up and restore](#back-up-and-restore)
- [Upgrade the schema](#upgrade-the-schema)

## First setup

```sh
novalit init --json
novalit project create example --name "Example" --json
novalit doctor --json
```

`init` creates the database or brings it to the schema of this binary. It is safe to repeat. `data.db` is the file it used.

## Settings

A flag beats its own variable.

| Variable | Flag | Meaning |
|---|---|---|
| `NOVALIT_DB` | `--db` | Database file. Default: `novalit/novalit.db` in the user data folder. |
| `NOVALIT_SERVER` | `--server` | Send every command to this server, not to a file. |
| `NOVALIT_TOKEN` | `--token` | Token of the server. Use the variable: flags show up in process lists and shell history. |
| `NOVALIT_PROJECT` | `--project` | Project name (slug). |
| `NOVALIT_JSON` | `--json` | JSON answers. |
| `NOVALIT_ACTOR` | `--actor` | Name in the history. Default: the login name. |
| `NOVALIT_PUBLIC_HOST` | `--public-host` | Host names of a trusted HTTPS proxy, only for `serve` and `mcp http`. |

- `NOVALIT_SERVER` beats `NOVALIT_DB`. The flag `--db` together with a server, from `--server` or from `NOVALIT_SERVER`, is a `VALIDATION_ERROR`. To use a file, unset `NOVALIT_SERVER`.
- `init`, `serve` and `mcp http` work on a file. They fail while `NOVALIT_SERVER` is set.
- A command never falls back from a server to a file.

## Check health

```sh
novalit doctor --json
novalit grant verify --all --json
```

Good: `quick_check` is `ok`, `grant_chain_ok` is `true`, and `outbox.DEAD` is 0. If one of the first two is bad, stop all writes, keep the file as it is and tell the person. Do not try to repair it.

## Run a server

Use a server when several agents or a web page need the same database. It runs until it is stopped:

```sh
novalit serve --bind 127.0.0.1:7420
```

- The web page is at the same address. `--no-ui` turns it off.
- The server also sends webhooks. `--no-webhooks` turns that off.
- Any address other than loopback needs a token, and so does `--public-host`. Without a token, every program on this machine can use the server. The person sets `NOVALIT_TOKEN` in the environment of the server.
- Ask the person before you start a server that others can reach.

## Use a server

With `NOVALIT_TOKEN` set by the person:

```sh
export NOVALIT_SERVER=http://127.0.0.1:7420
novalit task list --json
```

Everything works as with a file. `UNAUTHORIZED` means a wrong or missing token. `DAEMON_UNREACHABLE` means that no answer came, so a write may or may not have happened: see [troubleshooting](troubleshooting.md#daemon_unreachable).

## Connect over MCP

`novalit mcp stdio` serves the tools over standard input and output, for a tool that starts it itself. With `--server` it passes the calls on to a running server. With `--project` it allows that project only.

`novalit mcp http` serves them at `http://127.0.0.1:7421/mcp`, with the same token rule as `serve`.

How to register it differs per tool. `install.sh` in the NovaLit repository prints the exact setting for `mcp stdio`; it does not change the settings of a tool. The person adds it.

## Back up and restore

NovaLit has no backup command. You need the `sqlite3` program, which does not come with NovaLit; if it is missing, ask the person to install it. Set `NOVALIT_DB` to the file. This way is safe while NovaLit runs; copying the file is not, because recent changes can still be in a second file next to it. Choose a new name for each backup: an existing file is overwritten.

```sh
sqlite3 "$NOVALIT_DB" ".backup 'novalit-backup.db'"
novalit --db novalit-backup.db doctor --json
```

This does not change the database. A backup is not encrypted and holds all submitted text, so keep it as private as the original.

To restore, the person stops every NovaLit process, moves the old file and its `-wal` and `-shm` files aside, and puts the backup in place. Run `doctor` afterwards.

## Upgrade the schema

Before upgrading a database, NovaLit makes a private copy beside it and logs its path. Keep your own backup too. To go back, stop the server and use the previous binary with the saved copy.

1. Stop the server and every agent that uses the file.
2. Back up with the old state still in place, as above.
3. Install the new binary, then run:

```sh
novalit init --json
novalit doctor --json
```

4. Check `schema_version` and `quick_check`, then start the server again.

To go back, restore the backup and the old binary together.
