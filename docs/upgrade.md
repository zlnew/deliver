# Upgrade and go back

A new version can change the form of the database. An older version can not open
it after that. So make a backup first.

Do you come from Deliver? Read the next part. Do you already have NovaLit? Go to
[Upgrade](#upgrade).

## Replace webhooks

Before upgrading, back up the database, record the subscriptions you need and finish pending deliveries. The upgrade drops the webhook and outbox tables. It keeps old events. Remove `--no-webhooks` from startup scripts.

Run a [listener](../skills/novalit/references/events-and-listeners.md) for each project and destination. Start it before new work arrives. The first start skips history. To keep sending unattended, run that same command under a process supervisor. A listener can catch up after downtime. The server no longer sends or signs anything. For signed requests, use a script that reads the JSON bytes once, signs them with your receiver's key and sends those same bytes and the signature. Keep the key outside the command line.

## From Deliver to NovaLit

Up to 0.2.0-beta.3 NovaLit was called Deliver. The old names do not work any
more. Your data moves as a copy: the old files stay as they are, so you can
always [go back](#go-back-to-deliver). Plans, results, records and hashes do not
change.

### 1. Stop Deliver

Stop the server and every agent that uses it, and keep them stopped. What is
written to the old database after the copy does not come along. For the service:

```sh
systemctl --user disable --now deliver.service
```

Take the old settings, such as `DELIVER_DB`, out of your shell. If NovaLit finds
one without its new name, it stops and names both:

```text
error[VALIDATION_ERROR]: Replace DELIVER_DB with NOVALIT_DB.
```

### 2. Move your data

Choose one way.

**You have only the program.** [Install NovaLit](install.md#with-one-command) and
copy the database:

```sh
novalit init --from "${XDG_DATA_HOME:-$HOME/.local/share}/deliver/deliver.db"
```

Was your database in another place? Then name both files, and set `NOVALIT_DB` to
the new one: `novalit --db <new-file> init --from <old-file>`.

If you have a token file, copy the token too. This does not replace a file that
is already there:

```sh
(
  set -e
  umask 077
  old="$HOME/.config/deliver/env"
  new="$HOME/.config/novalit/env"
  [ -f "$old" ] && [ ! -e "$new" ] || exit 0
  mkdir -p "$HOME/.config/novalit"
  part=$(mktemp "$new.XXXXXX")
  trap 'rm -f "$part"' EXIT
  sed -n 's/^DELIVER_TOKEN=\(.\{1,\}\)$/NOVALIT_TOKEN=\1/p' "$old" > "$part"
  [ -s "$part" ] || exit 0
  ln "$part" "$new"
)
```

**You used the installer.** Get the new repository, look at the plan, and run it:

```sh
git clone https://github.com/zlnew/novalit.git
cd novalit
./install.sh --dry-run
./install.sh
```

Add `--service` to both if you had the service. The installer puts the program and
the skill in place, copies the database and the token, and lists the old files that
it leaves alone. It knows only the usual place of the old database. If yours was in
another place, do the step for the program first, and run the installer with
`NOVALIT_DB` set to the new file.

If you forget this step, NovaLit does not start with an empty database. It stops
and prints the command that copies the old one.

### 3. Check it

```sh
novalit doctor
novalit project list
```

Look for `quick_check: ok` and `grant_chain_ok: true`, and for your projects.

### 4. Connect your tools again

- **Agents with MCP:** add `novalit` as in the [README](../README.md#connect-an-agent),
  and remove the server `deliver`.
- **Agents with the skill:** add the [new one](install.md#add-the-agent-skill), and
  delete the old folder `deliver` in each skill folder. Else an agent has both.
- **Scripts:** use the names below.

Then start the server again with `novalit serve`. For the service:

```sh
systemctl --user daemon-reload
systemctl --user enable --now novalit.service
```

The address is the same as before.

### Every old and new name

| | Old | New |
|---|---|---|
| Name | Deliver | NovaLit |
| Command | `deliver` | `novalit` |
| Repository | `zlnew/deliver` | `zlnew/novalit` |
| Download | `deliver-<tag>-<target>` | `novalit-<tag>-<target>` |
| Database, in the data folder | `deliver/deliver.db` | `novalit/novalit.db` |
| Token file | `~/.config/deliver/env` | `~/.config/novalit/env` |
| Service | `deliver.service` | `novalit.service` |
| Backups of the installer | `~/.deliver-backup` | `~/.novalit-backup` |
| Skill | `deliver`, from `skills/deliver` | `novalit`, from `skills/novalit` |
| MCP server | `deliver` | `novalit` |
| MCP resources | `deliver://` | `novalit://` |
| Setting | `DELIVER_DB` | `NOVALIT_DB` |
| Setting | `DELIVER_SERVER` | `NOVALIT_SERVER` |
| Setting | `DELIVER_TOKEN` | `NOVALIT_TOKEN` |
| Setting | `DELIVER_PROJECT` | `NOVALIT_PROJECT` |
| Setting | `DELIVER_ACTOR` | `NOVALIT_ACTOR` |
| Setting | `DELIVER_JSON` | `NOVALIT_JSON` |
| Setting | `DELIVER_PUBLIC_HOST` | `NOVALIT_PUBLIC_HOST` |
| Setting of the install scripts | `DELIVER_VERSION` | `NOVALIT_VERSION` |
| Setting of the install scripts | `DELIVER_RELEASE_BASE` | `NOVALIT_RELEASE_BASE` |
| API header | `X-Deliver-Actor` | `X-NovaLit-Actor` |
| API header | `X-Deliver-Source` | `X-NovaLit-Source` |
| API header | `X-Deliver-Artifact-Hash` | `X-NovaLit-Artifact-Hash` |
| API header | `X-Deliver-Content-Hash` | `X-NovaLit-Content-Hash` |

What stays: keys such as `GRT-001`, states such as `DELIVERED`, events such as
`task.delivered`, the port 7420, and the addresses of the API.

Only for people who build or test NovaLit: the crates `deliver-cli`,
`deliver-core`, `deliver-server` and `deliver-store` are now `novalit-cli`,
`novalit-core`, `novalit-server` and `novalit-store`. All other settings changed
in the same way, from `DELIVER_` to `NOVALIT_`: `BIN`, `RELEASE_CANARY`,
`RELEASE_PREPARE_CHECK`, `TEST_DRAIN`, `TEST_HOOK_SECRET`, `TEST_ISO027_CHILD`,
`TEST_PROXY_CHILD`, `TEST_SECRET` and `TEST_WRITER`.

### Go back to Deliver

Stop NovaLit, and start the old program with its old settings. It finds its old
database as you left it. What you did in NovaLit since then is not in it, so keep
the new database too.

## Upgrade

Update scripts and agents before sending new results. Every new PASS needs
light. Use `--light PATH` or pipe output to `--light -`. MCP accepts text in
`light`. REST accepts `{"light":{"text":"5"}}` or a picture in
`light.picture_base64`. Check for secrets first. Each copy stays in the
database and its backups. Earlier results and their proof stay as they were.
A FAIL can still come without light.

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
