# Deliver web UI

The next web UI of Deliver. It started as an exact copy of the approved mockup (`ui-mockup/`) and has the same screens, words and styles. New are a client for the real server and a build that ships without the simulated data. The old UI in `ui/` ships until the cut-over.

The design, and why each screen is the way it is: [MOCKUP.md](MOCKUP.md) and [UX-AUDIT.md](UX-AUDIT.md), unchanged from the mockup. For commands, ports and builds this file counts.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Builds on simulated data and serves it at `http://127.0.0.1:7501`. Mock controls: Alt+D |
| `npm run check` | svelte-check (warnings fail) and `tsc` |
| `npm run build` | `dist/`, the files that ship |
| `npm test` | Both builds, then all tests on simulated data and on the shipped files (ports 7502 and 7504) |
| `npm run test:server` | Contract tests against a real `deliver serve` (ports 7510 to 7599) |
| `npm run shoot` | All screenshots, with axe and overflow checks (port 7503) |

## Two builds

| | `dist/` | `dist-mock/` |
|---|---|---|
| Entry | `src/main.ts` | `src/mock/main.ts` |
| Data | the real server, `src/lib/server.ts` | simulated, `src/mock/` |
| Mock controls, "Demo" badge and door | not in the files | yes |

Both entries call `src/start.ts`. Nothing outside `src/mock/` imports that folder; the app only knows optional `Extras` (`src/lib/client.ts`). `tests/production.spec.ts` reads the finished files to prove that nothing of it ships. `npm run dev` and the tests send the same strict policy as the server.

## What the server gets

`scripts/manifest.mjs` is the only place that knows the format (REST contract §6.9). `dist/manifest.json`:

```json
{
  "csp": "strict",
  "files": [
    { "path": "index.html", "sha256": "…", "size": 834, "cache": "revalidate", "br": { "sha256": "…", "size": 287 }, "gzip": { "sha256": "…", "size": 428 } }
  ]
}
```

- `path`, `sha256` and `size` are about the plain file. `br` and `gzip` are about `<path>.br` and `<path>.gz` beside it. Every file has both.
- `cache` is `immutable` for `assets/<name>-<8 characters>.js` and `.css` (and for icons named `*.v<number>.png`, of which there are none), otherwise `revalidate`.
- `csp: "strict"` asks for the policy without `blob:` workers.
- `dist/` holds nothing else. Rows are sorted by path, and the manifest is written last.
- There is no `sw.js` yet; the offline card adds it. Until then `ci/check-dist.mjs` refuses this folder, because it requires `sw.js` and its precache list.

## Contract tests

`npm run test:server` starts `../target/debug/deliver` (or `DELIVER_BIN`) with a database, token, home folder and port of its own, and removes them afterwards. The client runs against it directly, and the shipped app runs in a browser with it behind.

Tests for parts that a server may lack always run. They are expected to fail until the server has the part, and the run turns red if one passes unexpectedly. By default only A3 is expected to be missing. When A3 is merged, the default in `tests/server/deliver.mjs` becomes `all`. Until then, against a server with A3:

```sh
DELIVER_HAS=all npm run test:server
```

A list works too: `DELIVER_HAS=A1,A2`.

### Waiting on server

This branch starts at `1c7a35a`. That server has A1, A2, A4 to A8, and serves the strict policy, the manifest and the packed files. One part is left.

| Part | Until then the app | Proven by (`tests/server/`) |
|---|---|---|
| A3 text of the submitted file | says "No copy of this file was handed in" | `additions.spec.ts` "A3: …" (2), `app.spec.ts` "the whole way: live, a new file arrives with its text …" |

The rule is that a missing member is null. The app shows less and invents nothing.

## Deviations from the mockup

Allowed are only the removals for production and what the real server forces. "Seen" says if the screenshots show it.

| What | Why | Seen |
|---|---|---|
| No "Demo" badge, demo door, demo notes or mock controls. "Sign in" is the main button | Production | only in `dist/` |
| `size_bytes` is null when the server holds no copy, so "Size" is left out | §6.3 | `file-binary`, `file-pdf`, `file-in-receipt`, `ledger-receipt`, `detail-stale-check` |
| The server cannot tell "too large" from "not sent". Both say "No copy of this file was handed in" | §6.3 | no |
| File names follow the one algorithm of §6.3: decoded once, no query, no invisible characters | §6.3 | no |
| A file that changes while it loads is read once more: one retry for the task and its text together. After that the decision closes, and "Load it again" is offered. The note is kept | §6.3 | no |
| If the stored copy is broken, approving is refused with the reason and "Ask for changes" | §6.3 | no |
| An exact message, record or text is never shown from memory. When it cannot be read again, or the connection dropped since, "Could not load the message" and "Try again" take its place | §6.8 | `ledger-message-failed`, `ledger-receipt-failed` |
| "Send again" for a decision without an answer first reads the review and its file again. If the file changed, or the stored copy is broken and the decision was to approve, it cannot be sent. The banner says why, and "Review it again" leads back with the comment kept. "Ask for changes" can still be sent about a broken copy | §6.3 | `pending-changed`, `pending-broken`, `pending-unread` |
| The server searches the history: words that only the UI uses ("receipt issued") do not match. Pick the type instead. The search starts when typing pauses | §6.4 | `ledger-events-search` |
| The list of types shows all types. "Show 50 more" has no total | §6.4 | no |
| All lists are read again once the stream has started. In a large project "Updating…" can show for a moment | §6.4 | `tasks-large` |
| The approve dialog lists exactly the tasks that will pause, and says so | §6.5 | `specs-approve` |
| A message that is not about a task shows only its type | §6.6 | no |
| The exact message includes the receipt (`grant`), as it is sent | §6.8 | `ledger-message-exact`, `ledger-message-copied` ("Show all 34 lines", was 16) |
| Errors are plain sentences for each code, because the server sends only short technical ones. The reason why a task was not started does not name the other task | §1, §3 | no |
| A write without an answer is always "we don't know yet if this was saved", also when the server was never reached. A browser cannot tell the two apart | §2 | no |
| `Doctor.wal_pages` is gone. No view used it | §6.10 | no |
| The page background moved from `index.html` into the stylesheet | strict policy | no |
| The offline copy has its own database name, `deliver-summaries` | Production | no |

One bug of the mockup is fixed: a review opened from a link was not refreshed when only its task changed.

### Screenshots compared

499 pictures at the same sizes and states, with the clock stopped. In 421 no pixel differs. The other 78 were taken three more times from both versions, because some show a moving page: 51 of them have an identical pair. The 27 that are left are the ones named above.

After the first review, the 499 pictures were taken again from the version before and after its fixes, several times each. 479 have an identical pair. The other 20 show moving pages (skeletons, or a section that was still opening): the content is the same. Five states are new, 15 pictures: `pending-changed`, `pending-broken`, `pending-unread`, `ledger-message-failed` and `ledger-receipt-failed`. axe: 254 pages, 0 violations.

### Changes to the mockup's tests

None, except the port in `tests/smoke.spec.ts` (7492 is now 7502). The word test in `tests/clarity.spec.ts` walks four more states. In the simulated server, the stored record of a receipt event includes the receipt, as it is sent. The unchanged test of the exact message compares with that record.

## Size

First visit, page plus styles plus code: 107.0 KiB gzip, 91.7 KiB brotli. The mockup had 102.8 and 88.4 without its mock layer. The difference is the client for the real server.
