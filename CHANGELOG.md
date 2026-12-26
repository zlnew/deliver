# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.2.0-beta.5]

You can now see the proof: each result carries what was really seen, and a PASS without it is refused. You can ask for changes to a plan or reject it, and agents can ask you a question on a task. Your own tools can listen to what happens, in place of webhooks. **Two things can stop your scripts, so read the next part before you upgrade.**

### Breaking changes

- **A PASS needs light.** Light is what somebody saw: the output of a test, or a screenshot. Add `--light PATH`, or pipe the output to `--light -`. Over MCP and REST it is the field `light`. A FAIL, your own approval and accepting work without proof still work without light. Old results keep their proof.
- **Look for secrets before you send light.** The copy stays in the database and its backups, and it can not be taken out later.
- **Webhooks are gone**, with their signatures and `serve --no-webhooks`. Upgrading deletes the subscriptions and the messages that still wait. Old events stay readable. [Switch to a listener](docs/upgrade.md#replace-webhooks).
- **The form of the database changes** to schema 7. NovaLit first saves a copy beside it that ends in `.before-schema-7`. Beta 4 can not open the new form: [upgrade and go back](docs/upgrade.md#upgrade) says how.

### Added

- **Light.** A result keeps one text up to 256 KB or one PNG, JPEG or WebP picture up to 512 KB, unchanged and with its hash. On the page, a window shows it with who saw it, when, and for which version. It is loaded only when you open it. Text is never run, and hidden characters are marked. In the terminal use `novalit light ATT-001`. REST gives the same bytes. MCP gives the text, and only the type and size of a picture.
- **Decide on a plan.** An agent proposes a draft with `novalit spec propose`. You approve it, ask for changes with `spec revise` or refuse it with `spec reject`, with your words. You can still approve a draft that was not proposed. Editing a proposal takes it off the waiting list.
- **Questions.** An agent asks with `novalit task ask`, and you answer with `task answer`. Work can go on, but the task can not finish while a question is open.
- **Decide on the page.** One button on what waits for you, and then all choices for a plan, a task or a question. The attention list in the CLI, REST and MCP shows proposals and questions too.
- **Listeners.** `novalit listen` runs a command of yours for each event you choose. It remembers its place, tries again after a failure and stops at an hourly limit. Manage it with `novalit listener list`, `retry` and `forget`, or on the Beacons page. The page shows what a listener last heard, what waits, what was lost and why, but never its command.
- **New events** for proposals, decisions, questions and answers, with the person's words. `spec.proven` comes once for each approved revision, when everything in it is proven.

### Fixed

- The web server and MCP over HTTP stop within three seconds on Ctrl+C or SIGTERM, even with open streams.
- After you send work back, its checks show `MISSING` until new work and new results arrive. The old results stay in the history.
- With `--server`, accepting work that only needs approval now tells you to approve it instead.
- The steps for moving from Deliver skip a missing or empty token and keep a token file that is already there.

## [0.2.0-beta.4]

**Deliver is now NovaLit, and the old name stops working.** This breaks three things:

- **The command.** Run `novalit` in place of `deliver`. There is no old name beside it.
- **The settings.** Every `DELIVER_*` setting is now `NOVALIT_*`. If an old one is still set without its new name, the program stops and says which one, never its value.
- **The headers.** Your receivers must read `X-NovaLit-*`, with `X-NovaLit-Signature` in place of `X-Deliver-Signature`. Messages come from `novalit-webhook/<version>`. The headers of the API have the new name too.

**Your data does not move by itself.** Stop the old server, then follow [from Deliver to NovaLit](docs/upgrade.md#from-deliver-to-novalit): it copies your database and leaves the old one as it is. If the program finds only the old database, it stops and says what to do. It never starts empty.

- **Other new names:** the database `~/.local/share/novalit/novalit.db`, the token file `~/.config/novalit/env`, the service `novalit.service`, the MCP server `novalit` with addresses that start with `novalit://`, the skill `novalit`, the downloads `novalit-<tag>-<target>` and the repository `zlnew/novalit`.
- **Remove by hand:** the old skill and the old MCP server in your agent tools. If they stay, an agent sees both.
- **What stays:** your old files, all records, hashes and keys, the names of events and states, and port 7420.
- **New screen.** The Sky shows how much is proven and what waits for you. A plan is a star, and it shines as much as it is proven. A star with everything proven stays and shines; only its records cross the horizon. Each thing you asked for is a planet with one short line, and a press opens the rest. Each task is a probe with one of four lights. The laws of this sky are behind the "?".
- **Calmer and lighter.** Pages change without loading boxes, and the map comes to rest when nobody touches it. The download is smaller than before. An open page of beta 3 changes over to the new screen and stays signed in.
- New logo, new pictures, and a guide for the move.

## [0.2.0-beta.3]

This version does not change the form of the database again after 0.2.0-beta.2. If you come from an older version, read the warning there first: **back up your database before you upgrade.**

- **The star map.** The first page shows all plans as stars around a black hole. The more of a plan is proven, the brighter it is and the closer it comes; a plan with everything proven falls in. The map only shows what the lists under it say, works with mouse, touch and keyboard, and stops when you ask it to or when your system asks for less motion. Beacons have the same map, with a pulse for each message.
- **Records name who said yes.** They say "a yes from <name>" and "on the word of <name>" in place of always "your yes".
- **Pictures** in the README, made from an example project by one script.
- Drafts of texts to tell people about Deliver, in `docs/launch/`.
- The logo has no hole any more where the star crosses the ring.

## [0.2.0-beta.2]

**Back up your database before you upgrade.** This version changes its form to schema 4. It saves a private copy beside the database first and prints the path, which ends in `.before-schema-4`. The older version cannot open the new form: [upgrade and go back](docs/upgrade.md) says how.

This version does one thing: it shows what is proven. What did not help with that is gone.

- **Proof you can see.** A plan says how many of its requirements are proven. Each check says whether it is proven, failed or still without proof, who sent the result, and whether the same name did the work.
- **New web page.** Each plan is a star that gets brighter with every proof. Four places: what waits for you, all plans, all records, and webhooks. There are pages for one plan and one task, and everything the owner decides works with mouse, touch and keyboard.
- **A yes counts for what is on the screen.** If the plan or the work changes while you read, the page stops and asks you to look again.
- **Fewer states.** A task is open until it is delivered, rejected or canceled. Hand in work, send results, and the last one that was missing completes it, or asks for your yes when a check is only yours. You can accept work without proof, with a reason; it is recorded as your word, not as proof.
- **One waiting draft.** A new draft starts from the newest revision and replaces the draft that waited. Plans that wait for approval are in the attention list.
- **Removed:** steps and flags (they were new in beta 1), risk levels and scores, dependencies, references, and the commands ready, dispatch, claim and evaluate. Old records, results, events and hashes stay in the database, and old records still verify.
- **If you have scripts, these are gone:** the commands `flow`, `next`, `beat`, `done`, `ref`, `task ready`, `task claim`, `task dispatch`, `task evaluate` and `task flag-ambiguity`; the flags `--risk` and `--depends-on` of `task create`, `--risk` of `task list`, `--ambiguity` of `task submit`, `--refs` of `req add`, `--score` of `attest`, `--override` of `attention resolve`, and `--threshold`, `--borderline-min` and `--rule-json` of `ac add`. A check now has one of two kinds: `PROOF` or `HUMAN`. New: `task accept`.
- **Install with one line.** `get.sh` downloads the release, compares its checksum and installs it. The README has the line.
- The README starts with the problem and a short example. Details moved to pages in `docs/`.
- New logo.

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
