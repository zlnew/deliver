# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

- `release.sh` can publish a finished version after a beta or rc, and `install.sh` accepts its files.

- Steps can report flags or say they found none. Flags can trigger a second review and ask the owner for approval. In a flow, risk is now a note.

- A project can have a flow: its steps, saved in versions that never change. `flow set` and `flow show` check and show them, also over REST and MCP.
- Agents can take steps, report progress and answer through the CLI, REST and MCP. Task details show the holder and recent steps.
- Schema 3 only adds tables and columns. Back up the database before upgrading: going back means putting that backup back.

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
