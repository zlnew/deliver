# Deliver web UI

The web UI of Deliver. It started as an exact copy of the approved mockup (`ui-mockup/`) and has the same screens, words and styles. New are a client for the real server and a build that ships without the simulated data. It replaced the old UI, which is in the tag `ui-vanilla-final`.

The design, and why each screen is the way it is: [MOCKUP.md](MOCKUP.md) and [UX-AUDIT.md](UX-AUDIT.md), unchanged from the mockup. For commands, ports and builds this file counts.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Builds on simulated data and serves it at `http://127.0.0.1:7501`. Mock controls: Alt+D |
| `npm run check` | svelte-check (warnings fail) and `tsc` |
| `npm run build` | `dist/`, the files that ship |
| `npm test` | Both builds, then all tests on simulated data and on the shipped files (ports 7502 and 7504; with `UI_TEST_PORT=7540` 7540 and 7542) |
| `npm run test:server` | Contract tests and whole journeys against a real `deliver serve` (ports 7510 to 7559) |
| `npm run test:mockup` | The tests of the mockup, byte for byte, against this folder (port 7507) |
| `npm run test:visual` | Every picture of the mockup against the same picture of this folder (ports 7505 and 7506) |
| `npm run baseline` | Records the pictures of the mockup again. Only after a change of the list of pictures that was agreed on |
| `node scripts/test-mapping.mjs` | Checks that every test of the old UI has a row in `docs/ui-test-mapping.md`. `npm test` does it too |
| `npm run shoot` | All screenshots, with axe and overflow checks (port 7503) |

## Shared gate

`dist/` is committed, because the server embeds it when it is compiled. After a change of the UI run
`npm --prefix ui ci --ignore-scripts` and `npm --prefix ui run build` from the repository root and
commit `ui/dist` too. Then run `bash ci/ui-gate.sh` with Node 24, Rust and Playwright Chromium
available. The gate builds again and fails if `ui/dist` differs in any file, new files included.
Every file and encoded variant must match the manifest. CI runs the same gate in the release staging job.

Size is the first-visit HTML, CSS and JS excluding the worker. Record both encodings in
`ci/ui-shell.json`. Above 15% Brotli growth, update the measured bytes with a new `note`
and include a line `Shell size: <reason>` in the PR body. The comparison revision is the PR
base or the previous main commit in CI, locally the merge base with origin/main (override:
`UI_BASE_SHA`). The scheduled dependency report is advisory; the gate still requires current pins.

On discovery changes, append a dated `## Frozen interface — YYYY-MM-DD` note to
`docs/eval-plan.md`, referencing the prior date or hash and explaining the change.
Review the actual discovery diff on both transports, all pins, the baseline checksum and
fingerprint. Explain changed fixtures separately with `Fixture change: <reason>`.
Passing checks do not approve eval evidence.

## Two builds

| | `dist/` | `dist-mock/` |
|---|---|---|
| Entry | `src/main.ts` | `src/mock/main.ts` |
| Data | the real server, `src/lib/server.ts` | simulated, `src/mock/` |
| Mock controls, "Demo" badge and door | not in the files | yes |
| Service worker, `sw.js` | yes | no: a page for practice must not stay on a device |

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
- `csp: "strict"` says that the build works under the strict policy. `ci/check-dist.mjs` requires it. The server always sends that policy.
- `dist/` holds nothing else. Rows are sorted by path, and the manifest is written last.
- `sw.js` is the last file to be made: it holds the list of all the others. `tests/worker.spec.ts` runs `ci/check-dist.mjs` on this folder.

## Without a connection

`sw.js` keeps the files of the app on the device. The rules are in the REST contract §6.9. `fillWorker` in `scripts/manifest.mjs` writes three values into it: the list of files, which of them are asked from the server first, and the name of the cache, which changes with any change to any file.

- **Asked from the server first:** the page, the web manifest and the icons. The copy on the device is used when the request fails, on 502, 503 and 504, and after 3 seconds. **From the device first:** files with a hash in the name.
- **Never touched:** the API, the event stream, writes, requests with a token, and `sw.js` itself.
- **A new version** (`src/lib/updates.svelte.ts`) is looked for on each load and each time the event stream comes back, because a server that is replaced drops it. The next load always shows it. A page that is open goes on with its own version and says "A new version of Deliver is ready". Nothing is loaded again unless somebody presses the button.
- **The message waits** until the project is open and healthy: the stream is open, everything on the page was read after that, and nothing is out of date. Closing the message about the connection does not change that. It also waits while a write is under way or got no answer (`updates.safe`), because the key that makes "Try again" and "Send again" safe is only in this page. Closing a dialog gives up trying again, and with it the reason to wait.
- **The old UI** goes on until all its tabs are closed. Then the next load has the new UI, and only the new cache stays. An old page loads itself again as soon as another worker answers for it, also in other tabs, and loses what is typed there. So the new worker does not listen to the word of the old page (`DELIVER_SKIP_WAITING`), and takes over early only from a worker that answers its question (`DELIVER_FILES`). The old one does not answer. Whether the old cache is still there does not matter, because it can be deleted under a worker that goes on. The price: loading the only old tab again still shows the old UI. It has to be closed once.
- **What the old UI saved** is deleted: its caches by the worker when it takes over, its database `deliver-offline` by the page at each start (`src/lib/old-ui.ts`).
- **The saved list** (`src/lib/snapshots.ts`) has numbers, titles and states of tasks, only when the server wants no token. A start without a project in the address, as from the home screen, shows the list that was saved last. That need not be the project that somebody opened last, because a tab in the background saves its list too, and the page does not say so.
- **A server that takes requests but never answers:** the page is there after 3 seconds, and the saved list 3 seconds later, under "The server does not answer yet". The page goes on asking. After 30 seconds the request is given up, and it says "You are offline" with "Reconnect". If nothing is saved, only the empty lines of a page that loads are there until then.

### The old offline tests

All 13 tests of the old `offline.spec.ts` (tag `ui-vanilla-final`). The new ones run on the shipped files, in `tests/offline.spec.ts` and `tests/worker.spec.ts`.

| Old test | Now | Not kept, and why |
|---|---|---|
| 1. Cold start, nothing saved | "a cold start without a connection and without a saved list", "the build writes the list of files" | "Verify" and "Export" are not on this page any more, so there is nothing to switch off |
| 2. Cold start with a saved list | "a cold start with the network cut shows the saved list" | The id of the last event is not saved: every start reads all lists again after the stream is open (§6.4) |
| 3. Connection drops and returns | "writing is off without a connection and while the newest data loads" | |
| 4. Switching project | "switching project ends the old stream and never mixes two lists" | The switch no longer signs out (UI design §5). The list of the other project stays saved, under its own project |
| 5. 401 from the stream | "a server that begins to ask for a token" | |
| 6. The old cache goes after the handover | "an open tab goes on with its version", "another tab that loads the new version", and both "a release that changes only …" | The old page loaded itself again when a new worker took over. Now it asks |
| 7. One missing file | "one missing file: nothing is kept" | |
| 8. A write without an answer | `offline.spec.ts` "a decision without an answer: after a look at the server it is sent again with the key of the first time", `smoke.spec.ts` "a lost request leaves a pending banner; sending again applies it once", `server/client.spec.ts` "a write counts once per key" | The old test used "Verify receipts". That has no banner now, because it changes nothing |
| 9. The token is nowhere | "the token is kept for the tab and nowhere else", "the worker never answers for the API, …" | The token is in the session storage of the tab, by decision (UI design §5). Everywhere else is still checked |
| 10. Unknown position | "a position that the server does not know" | The saved list is not deleted then: it has no position |
| 11. The stream before the lists | "the page is not healthy before the stream is open and everything was read again after that", "nothing counts as new that was read before the stream was open" | The first read may be earlier, because all lists are read again after the stream is open (§6.4) |
| 12. Verify and export off until all is live | "writing is off without a connection and while the newest data loads", `offline.spec.ts` "the export stays off for as long as the newest data loads", `contract.spec.ts` "the report cannot be downloaded from memory when …" | |
| 13. The worker keeps out of the API | "the worker never answers for the API, the event stream, a token, a write or itself" | |

## Text that looks different from what a program reads

`src/lib/marks.ts` finds it and `Marked.svelte` shows it: in the submitted file, its name, its address, the words of the agent, the file name beside Approve, and every exact text (record, message, report). Only marks are added. The characters stay in the page, so copying gives the exact text. Each mark has a visible word or box, a title, and the same words for screen readers (`role="img"` with a name), at its place in the line.

**Hidden characters** (the mark says "hidden", or "direction"; several in a row share one mark with their number):

- "direction": U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069 (Unicode `Bidi_Control`).
- "hidden": every other character of these kinds: control characters (`Cc`: U+0000 to U+001F, U+007F to U+009F), format characters (`Cf`: among them U+00AD, U+200B to U+200D, U+2060 to U+2064, U+206A to U+206F, U+FEFF, U+FFF9 to U+FFFB, U+E0001, U+E0020 to U+E007F), everything else that is `Default_Ignorable_Code_Point` (among them U+034F, U+115F, U+1160, U+3164, U+FFA0, U+FE00 to U+FE0F, U+E0100 to U+E01EF), U+2028 and U+2029.
- Not marked: tab, line break, U+000D at the end of a line (Windows files), and one U+FE0F right after a picture sign such as U+26A0, because it only asks for the coloured form.

**A letter from another alphabet** is marked only when one word mixes alphabets. A word is letters, accents and digits in a row; a hidden character does not end it but is always a mark of its own and never a part of a letter, and the letter of a written `\n`, `\t`, `\r`, `\b`, `\f` or `\v` is no part of it. Only Latin, Greek, Cyrillic, Armenian and Cherokee count. The alphabet with most letters in the word is its own, at a tie the first in that list. The letters of the others are marked.

**Every place is marked.** There is no limit, so no number of harmless characters can hide one that matters. Characters that change the reading direction are counted first and with their lines, apart from the others: "This file has 2 hidden characters that change the reading direction, in line 1,202. It also has 7,200 other hidden characters."

What this does not find: a whole word in another alphabet, look-alikes inside one alphabet (`l` and `I`), wide or mathematical letters, unusual spaces such as U+00A0, and letters that are written right to left by nature, such as Hebrew, which still order themselves inside their own line. A few harmless things are marked too: "Δt", the invisible joiner inside some family pictures, and some rare Arabic signs for numbers.

The text is isolated: each line runs left to right on its own, and quoted texts cannot change places. So nothing in it can turn the words around it.

**Lines that are not shown.** A line beside "Make a decision" and beside "Approve and finish" says how many lines are on the screen now, 12 of a folded file, the first 200 or one page, and how many there are. "See all lines" reads the whole text again (`getWholeFile`, the endpoint of §6.3) and shows it only if its hash is the one that the review compared. If it is another one, `src/lib/changed.ts` notes that at once: every decision about this version stops, also in an open decision window, until a comparison that began later says that the copy is right. A slow or failed refresh ends nothing.

**A long text has pages** (`src/lib/pages.ts`). Only one page is drawn: at most 500 lines and 20,000 characters. A line that is longer has pages of its own ("Line 1 of 1, part 2 of 14"). "Show the next 500 lines", "Show the previous …" and "Go to line" reach every line, by keyboard too, and the words above them say where the page is. "Go to line" puts the focus on that line. Together the pages are the text, character by character, and "Copy the file" always copies all of it. The search of the browser finds only what is on the page.

Files of 256 KiB, in a window as wide as a phone (Chromium on a desktop computer, simulated data without delay, one measurement each):

| File | Open the review | See all lines | Next page | Before pages: see all lines |
|---|---|---|---|---|
| Only line breaks (262,144 lines) | 0.1 s | 0.1 s | under 0.1 s | 22 s |
| One letter in each line (131,072 lines) | 0.1 s | 0.1 s | under 0.1 s | 14 s |
| One line, plain | 0.1 s | it is one line | under 0.1 s | not measured |
| One line, every other character is U+0001 | 0.8 s | it is one line | 0.2 s | 2.1 s to open |
| One line, every other character is U+202E | 0.7 s | it is one line | 0.2 s | not measured |
| One line of JSON | 0.5 s | it is one line | 0.2 s | not measured |
| 80 columns, every other character is U+0001 | 0.1 s | 1.2 s | 0.3 s | 2.4 s |
| 80 columns, every other character is U+200B | 0.1 s | 0.9 s | 0.4 s | 1.0 s |
| 80 columns, two alphabets | 0.1 s | 0.5 s | 0.2 s | 1.5 s |

## Contract tests

`npm run test:server` starts `../target/debug/deliver` (or `DELIVER_BIN`) with a database, token, home folder and port of its own, and removes them afterwards. The client runs against it directly, and the shipped app runs in a browser with it behind.

`journeys.spec.ts` and `carried.spec.ts` go through whole tasks of a person in the shipped app. Each of their tests has a server of its own with the data of the mockup: `seed.ts` runs the mockup's own `seed('normal')`, writes down each step, and sends the same steps to the REST API in the same order. So the numbers are the same, for example `ATN-003`. Where the rules of the real server do not allow a state of the mockup, `seed.ts` says so and the first journey names it.

The server has every part of section 6 (A1 to A8), so no test is expected to fail. For an older server, `DELIVER_HAS=A1,A2` names the parts that it has.

## Conformance

The mockup in `ui-mockup/` is frozen, and this UI has to be the same. Three things prove it.

**Pictures.** `scripts/shots.mjs` has the list of the mockup's own evidence script, row by row: every screen and state at 390, 820 and 1440, and the main ones also at 360, 412, 768 and 1280, on a phone on its side, and with text at 200%. Together 499, of which 498 are compared. `npm run test:visual` opens each one in both builds, with the same simulated data, the same clock, the same time zone and language (`PLACE` in `scripts/shots.mjs`: Asia/Jakarta and en-US, not what the machine has), the same browser and the same fonts, and without movement.

- The tolerance is zero: not one pixel, and no other shade.
- Where this folder is meant to look different, `tests/visual/deviations.ts` has the one allowed change. The test makes that change on the page of the mockup, and then every pixel has to be the same. The unchanged picture still has to be different, so a deviation that is gone must leave the list.
- Known gap: `review-override-1440` is not compared. The line beside the decision moves its button under the resting mouse, so only here the button is drawn as pointed at. The same dialog is compared at 390 and 820.
- No picture gets a second try. What once depended on the moment a frame came is fixed in `openShot`: every layer is drawn again when the page has settled, and the page is laid out after every change.
- The pictures are 80 MB, so they are not in git. `tests/visual/baselines.json` has the SHA-256 of each one, and what they depend on: the browser, the fonts, the time zone, the language, the mockup and the list. A list that was recorded with another time zone or language is refused. The mockup, which is in git, makes them again, and they have to give the recorded hashes. Run `npm ci` in `ui-mockup/` once before.
- A machine with other fonts or another browser gets other hashes. There the baselines are taken from the mockup on that machine, and the comparison is just as strict.

**Tests.** `npm run test:mockup` copies `ui-mockup/tests` to `.mockup-tests`, checks that no byte differs, and runs them on this build. They name port 7492 in one place; the browser is told that it is 7507.

**Journeys.** See above.

The tests of the old UI are a second measure: [docs/ui-test-mapping.md](../docs/ui-test-mapping.md) says for each of them where it went.

### Known gap

When a review gets more urgent while its own row has the keyboard focus, the row moves and the focus is lost. The mockup does the same. The design (v1.1 section 6) says that a live event never does that. `carried.spec.ts` has a test for it that is marked as failing, and goes red when it is fixed.

## Deviations from the mockup

Allowed are only the removals for production and what the real server forces. "Seen" says if the screenshots show it.

| What | Why | Seen |
|---|---|---|
| No "Demo" badge, demo door, demo notes or mock controls. "Sign in" is the main button | Production | only in `dist/` |
| `size_bytes` is known only when the server holds a copy, and null when it does not. Then "Size" is left out | §6.3 | `file-binary`, `file-pdf`, `file-in-receipt`, `ledger-receipt`, `ledger-receipt-exact` at 1440, `detail-stale-check` |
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
| The sentence about a decision without an answer has a second wording, so it is two pieces of text. The words are the same; a few letters are drawn a fraction of a pixel further | §6.3 | `pending` at 1440 |
| Errors are plain sentences for each code, because the server sends only short technical ones. The reason why a task was not started does not name the other task | §1, §3 | no |
| A write without an answer is always "we don't know yet if this was saved", also when the server was never reached. A browser cannot tell the two apart | §2 | no |
| Hidden characters, letters from another alphabet and lines that are not shown are marked in the text and named beside the decision. See the section above | Security review | `marks-*`, and the line in every review of a file with more than 14 lines |
| "Show all 4,120 lines" and "See all lines" read the whole file. `getFile` still keeps the first 200 lines | §6.3, security review | `marks-all`, `marks-failed`, `marks-changed` |
| With large text on a phone, the bar with such a line stands under the file and does not stick, so it cannot cover it | Room | `marks-top`, `marks-approve` at 200% text |
| `Doctor.wal_pages` is gone. No view used it | §6.10 | no |
| The page background moved from `index.html` into the stylesheet | strict policy | no |
| The offline copy has its own database name, `deliver-summaries` | Production | no |
| The saved list says "You can read it, but you cannot decide until you are back." | A page where nothing can be decided has to say why | `offline-copy` |
| A start without a project in the address shows the list that was saved last, and names its project. The mockup said that nothing is saved | The installed app starts that way | new: `offline-copy-last` |
| A start with a server that does not answer shows the saved list after a while, under "The server does not answer yet" | 30 seconds of empty lines are too long | new: `offline-copy-slow` |
| "A new version of Deliver is ready.", with one new entry in the list of words | §6.9: an open page is not changed under the hands of a person | new: `update-ready`, `update-explained`, `update-loading`; `help-words`, `help-counters` |

Bugs of the mockup that are fixed here:

- A Markdown file with Windows line ends, or with U+2028 in a line, was shown with those lines empty. In code, a character outside the first 65,536 could be cut in two.
- A byte order mark, spaces and empty lines at the end of a text were left out of the viewer.
- A review opened from a link was not refreshed when only its task changed.
- A first connection that took longer than 150 ms was announced to screen readers as "Updating." and "Everything is up to date.", as if something had been wrong. The word on the screen is the same as before.
- Closing a view reported its old connection error again, which could drop a good connection.

### Screenshots compared

`npm run test:visual` does this now, without a tolerance. What follows is how it was compared before, by hand.

499 pictures at the same sizes and states, with the clock stopped. In 421 no pixel differs. The other 78 were taken three more times from both versions, because some show a moving page: 51 of them have an identical pair. The 27 that are left are the ones named above.

After the first review, the 499 pictures were taken again from the version before and after its fixes, several times each. 479 have an identical pair. The other 20 show moving pages (skeletons, or a section that was still opening): the content is the same. Ten states are new, 30 pictures: `pending-changed`, `pending-broken`, `pending-unread`, `pending-overtaken`, `ledger-message-failed`, `ledger-receipt-failed`, `pulse-export-failed`, `pulse-export-offline`, `review-copy-broke` and `review-file-changed`. axe: 264 pages, 0 violations.

With the marks, 30 pictures of 15 pages without a long file were taken from the version before and after, without motion: all are identical. Seventeen states are new, 62 pictures: twelve `marks-*` (44) and five `many-*` (18). Every review of a file with more than 14 lines has the new line above its button. All of it is 608 pictures now. axe: 308 pages, 0 violations. On a very busy machine `specs-skeleton-1440` can report the contrast of a `select`: then the picture came so late that it caught the version list in the first 20 ms of fading in. When it has arrived it has no violation.

### Changes to the mockup's tests

No test was removed or skipped. `file.spec.ts`, `newcomer.spec.ts` and `helpers.ts` are the same. The port comes from `tests/node.mjs`. These differ:

- `smoke.spec.ts`, port: 7492 is now 7502.
- `smoke.spec.ts`, "the skeleton waits 150 ms": its first part runs on the page's own clock, which the test moves in steps of 10 ms, so a busy machine cannot make it fail. It now expects that the skeleton was only ever `waiting`. Before, it expected only that it was never `shown`. The second part, with slow answers, is the same.
- `connection.spec.ts`: one new test. A slow start shows "Updating…" but is not announced to screen readers; a real drop still is. The other tests are the same.
- `clarity.spec.ts`: the word test walks seventeen more states.
- `playwright.config.ts`: port 7502, a second server on 7504 for the shipped build in `dist/`, and `tests/server` is left out because it has its own command.

New here, without a counterpart in the mockup: `contract.spec.ts`, `marks.spec.ts`, `offline.spec.ts`, `old-ui.spec.ts`, `policy.spec.ts`, `production.spec.ts`, `update.spec.ts`, `worker.spec.ts`, `unit/`, `server/` and `visual/`. `access.spec.ts` and `carried.spec.ts` have what the old UI proved and the mockup does not. The offline and worker tests start their own server, on ports 7530 to 7535: requests of a service worker do not pass through the tools of the test.

In the simulated server, the stored record of a receipt event includes the receipt, as it is sent. The unchanged test of the exact message compares with that record.

## Size

First visit, page plus styles plus code: 115.6 KiB gzip, 98.9 KiB brotli. The marks, the pages of a long text and the line beside the decision are 5.9 and 5.1 of that. The mockup had 102.8 and 88.4 without its mock layer. The rest of the difference is the client for the real server, and 1.2 KiB brotli for new versions and the offline start. `sw.js` comes after the page: 1.3 KiB brotli.
