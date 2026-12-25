# Upgrade and go back

A new version can change the form of the database. An older version can not open
it after that. So make a backup first.

## Upgrade

1. Stop the server and every agent that uses the database.
2. Back up the database. This needs the `sqlite3` program. Set `DELIVER_DB` to
   your database file; the usual place is in [install](install.md#check-it).

   ```sh
   sqlite3 "$DELIVER_DB" ".backup 'deliver-backup.db'"
   ```

   Use a new name each time: an existing file is overwritten. The backup is not
   encrypted and holds everything that was handed in, so keep it private.
3. Install the new version. The old program stays as `~/.local/bin/deliver.bak`.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/zlnew/deliver/main/get.sh | bash -s -- --yes
   ```

   In a checkout, use `./install.sh --force` instead. It moves the old program to
   `~/.deliver-backup`.
4. Update the database and check it.

   ```sh
   deliver init
   deliver doctor
   ```

   `quick_check: ok` and `grant_chain_ok: true` are good. If Deliver changes the
   form of the database, it also makes a copy beside it and prints the path, for
   example one that ends in `.before-schema-4`.
5. Start the server again.

## Go back

Work done after the upgrade is not in the backup. Keep the newer database if you
need it.

1. Stop the server and every agent.
2. Put the old program back:

   ```sh
   mv ~/.local/bin/deliver.bak ~/.local/bin/deliver
   ```

3. Move the database file aside, together with the files next to it that end in
   `-wal` and `-shm`.
4. Copy the backup to the place of the database file.
5. Run `deliver doctor`, then start the server.
