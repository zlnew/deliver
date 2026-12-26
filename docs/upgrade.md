# Upgrade and go back

A new version can change the form of the database. An older version can not open
it after that. So make a backup first.

Do you come from Deliver? Read the next part. Do you already have NovaLit? Go to
[Upgrade](#upgrade).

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
`RELEASE_PREPARE_CHECK`, `TEST_DRAIN`, `TEST_ISO027_CHILD`,
`TEST_PROXY_CHILD`, `TEST_SECRET` and `TEST_WRITER`.

### Go back to Deliver

Stop NovaLit, and start the old program with its old settings. It finds its old
database as you left it. What you did in NovaLit since then is not in it, so keep
the new database too.

## Upgrade

Do you come from 0.2.0-beta.4 or older? Then first read the two parts below:
[send light](#send-light-with-a-pass) and [replace webhooks](#replace-webhooks).

1. Stop the server, every agent and every listener that uses the database.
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
   example one that ends in `.before-schema-7`.
5. Start the server again.

### Send light with a PASS

Light is what somebody really saw: the output of a test, or a screenshot. A PASS
without it is refused, so change your scripts and tell your agents:

- **Commands:** add `--light PATH`, or pipe the output to `--light -`.
- **MCP:** put the text in `light`. If an agent uses the skill, add the
  [new one](install.md#add-the-agent-skill).
- **REST:** add `"light":{"text":"5"}`, or a picture in `light.picture_base64`.

Look for secrets before you send it. The copy stays in the database and its
backups, and it can not be taken out later. A FAIL can still come without light.
Earlier results and their proof stay as they were.

### Replace webhooks

NovaLit no longer sends or signs messages itself. A
[listener](../skills/novalit/references/events-and-listeners.md) runs a command
of yours in place of that. The upgrade deletes the webhooks and the messages that
still wait. Old events stay.

1. Before the upgrade, write down which events went where, and let the waiting
   messages finish. Take `--no-webhooks` out of your start scripts.
2. After the upgrade, start one listener for each project and receiver, before new
   work arrives. Its first start skips what happened earlier. Later it goes on
   where it stopped.
3. To keep it running, start the same command from a service manager such as systemd.

Did your receiver check a signature? Then let the listener run a script that reads
the JSON once, signs those exact bytes with your key and sends both. Keep the key
out of the command line.

## Go back

Work done after the upgrade is not in the backup. Keep the newer database if you
need it.

1. Stop the server, every agent and every listener.
2. Put the old program back:

   ```sh
   mv ~/.local/bin/novalit.bak ~/.local/bin/novalit
   ```

3. Move the database file aside, together with the files next to it that end in
   `-wal` and `-shm`.
4. Copy your backup, or the copy that NovaLit made, to the place of the database file.
5. Run `novalit doctor`, then start the server.
