# Upgrade and go back

A new version can change the form of the database. An older version can not open
it after that. So make a backup first.

## From Deliver to NovaLit

Stop agents and servers before copying. For a systemd user service run
`systemctl --user stop deliver.service`. Keep it stopped. Back up the old
database first. Writes made to one copy never reach the other.

Save any custom paths. Remove the old settings from your shell before
running the new command. Leave the server and database settings unset for
the default local move. The data folder is `$XDG_DATA_HOME` or
`~/.local/share` when unset.

### With the installer

From a NovaLit checkout, run `./install.sh --dry-run`, then `./install.sh`.
Add `--service` to both commands for a Linux user service. The installer
copies the default database and token if their destinations are missing.
It lists the old files it leaves behind. For a custom database, use the
manual copy below before installing the service.

### Without the installer

[Install the program](install.md#with-one-command). Then run the following
once. For a custom database, replace the source path and give a fresh
destination with `novalit --db <new-file> init --from <old-file>`.

```sh
novalit init --from "${XDG_DATA_HOME:-$HOME/.local/share}/deliver/deliver.db"
```

If you used the old token file, copy the token privately. This refuses
to replace an existing file.

```sh
(
  set -eC
  umask 077
  mkdir -p "$HOME/.config/novalit"
  sed -n 's/^DELIVER_\(TOKEN=.\)/NOVALIT_\1/p' "$HOME/.config/deliver/env" > "$HOME/.config/novalit/env"
)
```

### Check the move

Run `novalit doctor`. Look for `quick_check: ok` and `grant_chain_ok: true`.
Run `novalit --project <slug> grant verify` for each project. Update shell
settings, webhook receivers, service files and agent configurations before
restarting work. Change both the MCP server name and its command to
`novalit`. Update the skill folder in each tool. Record keys, event names,
hashes and states such as `DELIVERED` stay the same.

To go back, stop NovaLit and use the old program with its original files
and settings. Keep the new database if any work happened after the move.

| Old | New |
|---|---|
| `Deliver` | `NovaLit` |
| `deliver` | `novalit` |
| `zlnew/deliver` | `zlnew/novalit` |
| `deliver-<tag>-<target>` | `novalit-<tag>-<target>` |
| `deliver/deliver.db` | `novalit/novalit.db` |
| `~/.config/deliver/env` | `~/.config/novalit/env` |
| `deliver.service` | `novalit.service` |
| `skills/deliver` | `skills/novalit` |
| `~/.deliver-backup` | `~/.novalit-backup` |
| `deliver://` | `novalit://` |
| `deliver-webhook/` | `novalit-webhook/` |
| `deliver-cli` | `novalit-cli` |
| `deliver-core` | `novalit-core` |
| `deliver-server` | `novalit-server` |
| `deliver-store` | `novalit-store` |
| `X-Deliver-Actor` | `X-NovaLit-Actor` |
| `X-Deliver-Source` | `X-NovaLit-Source` |
| `X-Deliver-Artifact-Hash` | `X-NovaLit-Artifact-Hash` |
| `X-Deliver-Content-Hash` | `X-NovaLit-Content-Hash` |
| `X-Deliver-Event` | `X-NovaLit-Event` |
| `X-Deliver-Delivery` | `X-NovaLit-Delivery` |
| `X-Deliver-Timestamp` | `X-NovaLit-Timestamp` |
| `X-Deliver-Signature` | `X-NovaLit-Signature` |
| `DELIVER_DB` | `NOVALIT_DB` |
| `DELIVER_SERVER` | `NOVALIT_SERVER` |
| `DELIVER_TOKEN` | `NOVALIT_TOKEN` |
| `DELIVER_PROJECT` | `NOVALIT_PROJECT` |
| `DELIVER_ACTOR` | `NOVALIT_ACTOR` |
| `DELIVER_JSON` | `NOVALIT_JSON` |
| `DELIVER_PUBLIC_HOST` | `NOVALIT_PUBLIC_HOST` |
| `DELIVER_VERSION` | `NOVALIT_VERSION` |
| `DELIVER_RELEASE_BASE` | `NOVALIT_RELEASE_BASE` |
| `DELIVER_RELEASE_CANARY` | `NOVALIT_RELEASE_CANARY` |
| `DELIVER_RELEASE_PREPARE_CHECK` | `NOVALIT_RELEASE_PREPARE_CHECK` |
| `DELIVER_BIN` | `NOVALIT_BIN` |
| `DELIVER_TEST_DRAIN` | `NOVALIT_TEST_DRAIN` |
| `DELIVER_TEST_HOOK_SECRET` | `NOVALIT_TEST_HOOK_SECRET` |
| `DELIVER_TEST_ISO027_CHILD` | `NOVALIT_TEST_ISO027_CHILD` |
| `DELIVER_TEST_PROXY_CHILD` | `NOVALIT_TEST_PROXY_CHILD` |
| `DELIVER_TEST_SECRET` | `NOVALIT_TEST_SECRET` |
| `DELIVER_TEST_WRITER` | `NOVALIT_TEST_WRITER` |

## Upgrade

1. Stop the server and every agent that uses the database.
2. Back up the database. This needs the `sqlite3` program. Set `NOVALIT_DB` to
   your database file; the usual place is in [install](install.md#check-it).

   ```sh
   sqlite3 "$NOVALIT_DB" ".backup 'novalit-backup.db'"
   ```

   Use a new name each time: an existing file is overwritten. The backup is not
   encrypted and holds everything that was handed in, so keep it private.
3. Install the new version. The old program stays as `~/.local/bin/novalit.bak`.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/zlnew/novalit/main/get.sh | bash -s -- --yes
   ```

   In a checkout, use `./install.sh --force` instead. It moves the old program to
   `~/.novalit-backup`.
4. Update the database and check it.

   ```sh
   novalit init
   novalit doctor
   ```

   `quick_check: ok` and `grant_chain_ok: true` are good. If NovaLit changes the
   form of the database, it also makes a copy beside it and prints the path, for
   example one that ends in `.before-schema-4`.
5. Start the server again.

## Go back

Work done after the upgrade is not in the backup. Keep the newer database if you
need it.

1. Stop the server and every agent.
2. Put the old program back:

   ```sh
   mv ~/.local/bin/novalit.bak ~/.local/bin/novalit
   ```

3. Move the database file aside, together with the files next to it that end in
   `-wal` and `-shm`.
4. Copy the backup to the place of the database file.
5. Run `novalit doctor`, then start the server.
