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

The server has every part of section 6 (A1 to A8), so no test is expected to fail. For an older server, `DELIVER_HAS=A1,A2` names the parts that it has.

## Deviations from the mockup

Allowed are only the removals for production and what the real server forces. "Seen" says if the screenshots show it.

| What | Why | Seen |
|---|---|---|
| No "Demo" badge, demo door, demo notes or mock controls. "Sign in" is the main button | Production | only in `dist/` |
| `size_bytes` is known only when the server holds a copy, and null when it does not. Then "Size" is left out | §6.3 | `file-binary`, `file-pdf`, `file-in-receipt`, `ledger-receipt`, `detail-stale-check` |
| The server cannot tell "too large" from "not sent". Both say "No copy of this file was handed in" | §6.3 | no |
| File names follow the one algorithm of §6.3: decoded once, no query, no invisible characters | §6.3 | no |
| A file that changes while it loads is read once more: one retry for the task and its text together. After that the decision closes, and "Load it again" is offered. The note is kept | §6.3 | no |
| If the stored copy is broken, approving is refused with the reason and "Ask for changes" | §6.3 | no |
| An exact message, record or text is never shown from memory. When it cannot be read again, or the connection dropped since, "Could not load the message" and "Try again" take its place. "Download the report" follows the same rule and is not offered then. An old answer does not come back with the connection either, also not one that arrives late: the text waits for a new one. The report is read again each time its dialog opens | §6.8 | `ledger-message-failed`, `ledger-receipt-failed`, `pulse-export-failed`, `pulse-export-offline` |
| "Send again" for a decision without an answer first reads the review and its file again. If the file changed, or the stored copy is broken and the decision was to approve, it cannot be sent. The banner says why, and "Review it again" leads back with the comment kept. "Ask for changes" can still be sent about a broken copy | §6.3 | `pending-changed`, `pending-broken`, `pending-unread` |
| When somebody else decided something different before a decision without an answer arrived, the banner says so. The mockup said "Decision confirmed" for every decided review. A real server takes a new file only after such a decision, and the new file gets a new review. Both comments are shown, each with its owner | §6.3 | `pending-overtaken` |
| If the file or its stored copy changes while somebody decides, approving stops at once in the open dialog, which says why. A changed file stops every decision; a broken copy stops only approving. The comment is kept | §6.3 | `review-copy-broke`, `review-file-changed` |
| While a decision without an answer is on the page, the message about the connection does not lie over it. The banner says what works, and the word in the top bar stays | §6.3 | `pending-unread` |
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

Bugs of the mockup that are fixed here:

- A review opened from a link was not refreshed when only its task changed.
- A first connection that took longer than 150 ms was announced to screen readers as "Updating." and "Everything is up to date.", as if something had been wrong. The word on the screen is the same as before.
- Closing a view reported its old connection error again, which could drop a good connection.

### Screenshots compared

499 pictures at the same sizes and states, with the clock stopped. In 421 no pixel differs. The other 78 were taken three more times from both versions, because some show a moving page: 51 of them have an identical pair. The 27 that are left are the ones named above.

After the first review, the 499 pictures were taken again from the version before and after its fixes, several times each. 479 have an identical pair. The other 20 show moving pages (skeletons, or a section that was still opening): the content is the same. Ten states are new, 30 pictures: `pending-changed`, `pending-broken`, `pending-unread`, `pending-overtaken`, `ledger-message-failed`, `ledger-receipt-failed`, `pulse-export-failed`, `pulse-export-offline`, `review-copy-broke` and `review-file-changed`. axe: 264 pages, 0 violations.

### Changes to the mockup's tests

No test was removed or skipped. `file.spec.ts`, `newcomer.spec.ts` and `helpers.ts` are the same. These differ:

- `smoke.spec.ts`, port: 7492 is now 7502.
- `smoke.spec.ts`, "the skeleton waits 150 ms": its first part runs on the page's own clock, which the test moves in steps of 10 ms, so a busy machine cannot make it fail. It now expects that the skeleton was only ever `waiting`. Before, it expected only that it was never `shown`. The second part, with slow answers, is the same.
- `connection.spec.ts`: one new test. A slow start shows "Updating…" but is not announced to screen readers; a real drop still is. The other tests are the same.
- `clarity.spec.ts`: the word test walks eight more states.
- `playwright.config.ts`: port 7502, a second server on 7504 for the shipped build in `dist/`, and `tests/server` is left out because it has its own command.

New here, without a counterpart in the mockup: `contract.spec.ts`, `policy.spec.ts`, `production.spec.ts`, `unit/` and `server/`.

In the simulated server, the stored record of a receipt event includes the receipt, as it is sent. The unchanged test of the exact message compares with that record.

## Size

First visit, page plus styles plus code: 108.1 KiB gzip, 92.5 KiB brotli. The mockup had 102.8 and 88.4 without its mock layer. The difference is the client for the real server.
