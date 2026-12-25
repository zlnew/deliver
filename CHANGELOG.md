# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

**Back up your database before upgrading.** Schema 4 saves a private copy beside the database before it changes anything. Look for the printed path ending in `.before-schema-4` or a numbered copy. To go back, stop Deliver and use the previous binary with a separate copy of that backup. Keep the newer database for any work done since the upgrade.

- Spec lists count proven requirements. Spec details show proof for each requirement and check. Task checks show who sent each result and whether that name also submitted the work.
- A new draft copies the newest revision and replaces any waiting draft. Attention lists include drafts with checks. The existing `spec.drafted` event announces each new draft.
- Tasks start open. Submit work and send pass or fail results for proof checks. The last passing result delivers the work or asks the owner for sign-off. Owners can accept missing proof with a reason.
- Removed steps, flags, references, dependencies, risk levels, scoring, and the ready, dispatch, claim and evaluate commands. Old records, results, scores, reasons, references, events and hashes stay in the database. The report keeps historical evidence.

## [0.2.0-beta.1]

**Back up your database before you upgrade.** This version changes its form to schema 3. It only adds tables and columns, but the older version cannot open it any more: going back means putting that backup back.

- Steps. A project can say which steps its work goes through, for example work, check, review. Agents ask Deliver for the next step with `next`, say that they are still busy with `beat`, and answer with `done`. Two agents never get the same step, nobody reviews their own work under the same name, and after the last try the owner is asked.
- Flags. A step can report what it found, for example "database: it adds a table", or say that it found nothing. The project says for each flag whether the owner is asked. A second review can be there only for flagged work.
- `flow set` and `flow show` save and show the steps and flags of a project. Saved versions never change, and a task keeps the version it started with.
- All of this works through the CLI, REST and MCP. Projects without steps work as before.
- For a task with steps, risk is only a note. The flags decide whether the owner is asked.

## [0.1.0-beta.2]

- `install.sh` installs the binary, the database and the agent skill on Linux and macOS, and prints the MCP setting for each tool. `--dry-run` shows the plan first.
- New web UI with the same five views, for phones, tablets and wide screens. It works offline for reading and can be installed. Close all open tabs of the old UI once; then the new one loads. The offline list that the old UI saved in the browser is deleted.
- The server sends a strict Content-Security-Policy with the web UI.
- Submit an optional UTF-8 file (up to 256 KiB) via REST or MCP `artifact_text` or CLI `task submit --text-file`. Reviewers can read it as plain text. Deliver checks SHA-256 on submission and again before every grant.
- Back up the database before upgrading: schema 2 requires restoring that backup to go back. Copies are unencrypted, including in the WAL and backups. Rebinding is not secure erasure. The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets.

- Accept trusted TLS proxy hosts with `--public-host` or `DELIVER_PUBLIC_HOST` on `serve` and `mcp http`; a token is required.
- Add `release.sh` to check, prepare, build, tag and publish a release locally when GitHub Actions is unavailable; `tag` and `publish` need `--confirm`, and local glibc builds are labelled in the notes.

## [0.1.0-beta.1]

The date will be set at release.

### Added

- Core lifecycle and triage decisions, grant digests and chain verification.
- SQLite schema migrations, scoped writes, event recording and idempotent replay.
- Immutable references with search, plus draft specification trees and
  confirmed removal limited to drafts.
