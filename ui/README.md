# Deliver web UI

The Deliver web UI uses a real server in production and simulated data for local development.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Builds on simulated data and serves it at `http://127.0.0.1:7501`. Mock controls: Alt+D |
| `npm run check` | svelte-check (warnings fail) and `tsc` |
| `npm run build` | `dist/`, the files that ship |
| `npm test` | Both builds, then all tests on simulated data and on the shipped files (ports 7502 and 7504; with `UI_TEST_PORT=7540` 7540 and 7542) |
| `npm run test:server` | Contract tests and whole journeys against a real `deliver serve` (ports 7510 to 7559) |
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

Review MCP discovery changes on both transports against the Rust discovery fixture.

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
- **The saved list** (`src/lib/snapshots.ts`) has numbers, titles and states of tasks, only when the server wants no token. A start without a project in the address, as from the home screen, shows the list that was saved last. That need not be the project that somebody opened last, because a tab in the background saves its list too, and the page does not say so.
- **A server that takes requests but never answers:** the page is there after 3 seconds, and the saved list 3 seconds later, under "The server does not answer yet". The page goes on asking. After 30 seconds the request is given up, and it says "You are offline" with "Reconnect". If nothing is saved, only the empty lines of a page that loads are there until then.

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

| File | Open the review | See all lines | Next page |
|---|---|---|---|---|
| Only line breaks (262,144 lines) | 0.1 s | 0.1 s | under 0.1 s |
| One letter in each line (131,072 lines) | 0.1 s | 0.1 s | under 0.1 s |
| One line, plain | 0.1 s | it is one line | under 0.1 s |
| One line, every other character is U+0001 | 0.8 s | it is one line | 0.2 s |
| One line, every other character is U+202E | 0.7 s | it is one line | 0.2 s |
| One line of JSON | 0.5 s | it is one line | 0.2 s |
| 80 columns, every other character is U+0001 | 0.1 s | 1.2 s | 0.3 s |
| 80 columns, every other character is U+200B | 0.1 s | 0.9 s | 0.4 s |
| 80 columns, two alphabets | 0.1 s | 0.5 s | 0.2 s |

## Contract tests

`npm run test:server` starts `../target/debug/deliver` (or `DELIVER_BIN`) with a database, token, home folder and port of its own, and removes them afterwards. The client runs against it directly, and the shipped app runs in a browser with it behind.

`journeys.spec.ts` and `carried.spec.ts` run each test against a separate server. `seed.ts` records the steps from `seed('normal')` and replays them through the REST API so identifiers such as `ATN-003` stay consistent. The first journey checks where server rules change the resulting state.

The server has every part of section 6 (A1 to A8), so no test is expected to fail. For an older server, `DELIVER_HAS=A1,A2` names the parts that it has.

## Known gap

When a review gets more urgent while its own row has the keyboard focus, the row moves and the focus is lost. `carried.spec.ts` has a test for it that is marked as failing, and goes red when it is fixed.

## Size

For the first visit, see `ci/ui-shell.json` for the gzip and Brotli sizes of the HTML, styles and JavaScript. The service worker loads separately.
