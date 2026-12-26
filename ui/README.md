# NovaLit web UI

The NovaLit web UI uses a real server in production and simulated data for local development.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Builds on simulated data and serves it at `http://127.0.0.1:7501`. Mock controls: Alt+D |
| `npm run check` | svelte-check (warnings fail) and `tsc` |
| `npm run build` | `dist/`, the files that ship |
| `npm test` | Both builds, then all tests on simulated data and on the shipped files (ports 7502 and 7504; with `UI_TEST_PORT=7540` 7540 and 7542) |
| `npm run test:server` | Contract tests and the shipped app against a real `novalit serve` (ports 7510 to 7559) |
| `npm run shoot` | All screenshots, with axe and overflow checks (port 7503) |

## Pictures for the README

After `npm --prefix ui ci --ignore-scripts` this makes all files in `docs/images/` again, from the repository root:

```sh
cargo build -p novalit-cli && node ui/scripts/pictures.mjs
```

It needs Playwright Chromium. It starts a real server with a temporary database (port 7505, or `PORT` from 7500 to 7599), fills it with the made-up work in `scripts/example.mjs`, takes the pictures and removes everything. It uses `target/debug/novalit`, or `NOVALIT_BIN`. It stops when a page has an error or a picture is above 400 KB. Look at the pictures before you commit them. `link.png` is the picture for links to the repository.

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

## The frame

Four pages, `src/views/`, and two that they lead to:

| Page | Address `#/<project>/…` | Shows |
|---|---|---|
| Sky | `now` | The star map, what waits for the owner, what is out in the dark, how far the light has come |
| Stars | `plans` | Every plan with its light. Bright: all proven. Rising: some. Dark: none. Nebula: not approved |
| Plan | `plan/SPEC-001`, `plan/SPEC-001/2`, `plan/SPEC-001/REQ-001` | One line for each requirement, its checks and results inside, the tasks, the text, and what changed since the revision before. The last address opens that requirement |
| Task | `task/TASK-001` | What has to come to light (its checks), what came back (the work), why it was sent, its launches. The owner decides here |
| Horizon | `records`, `records/GRT-001` | Every crossing (record), newest first; the look for cracks (the check of all records); the export |
| Beacons | `beacons` | The listeners of this project: what they heard, what waits and what was lost. It looks again every 3 seconds, because a listener makes no event |

- **Look:** `src/styles/base.css`, dark only. The font is Archivo (`src/styles/archivo.woff2`, with its license beside it). It ships as a file of its own and is not part of the size below.
- **Logo:** `src/lib/brand.ts` draws it for the header, `favicon.svg` and, through `scripts/icons.mjs`, every app icon. Small sizes have fewer lines.
- **Words.** A star is a plan, a planet a requirement, a probe a task, a signal a proof, a cycle a revision, a beacon a listener, and the event horizon the records. The help (`HelpDialog.svelte`) explains them, together with the six laws.
- **The line of a planet** (`src/lib/brief.ts`) says how it is and the one thing that explains it. The word is what the server says; the rest never says more light than that. `tests/unit/brief.spec.ts` has every case.
- **Pictures** are lists of shapes (`src/lib/shapes.ts`), drawn by `Drawing.svelte`. `Sigil.svelte` and `Sign.svelte` are the small signs, `Vista.svelte` the large one at the top of a page. Their light is painted once in `Backdrop.svelte`.
- **Motion** (`src/lib/motion.ts`) is one thing: something comes or goes by its light, in 160 ms. Nothing slides and nothing repeats. A page arrives whole: the old one stays until the new one has its data, but at most 400 ms. With `prefers-reduced-motion` nothing moves.
- **The nova** (`Nova.svelte`, decided in `App.svelte`) plays once, when the last planet of a star is lit while the window is seen and the connection is live. What was true at the start, after a lost connection or in a hidden window is old news.
- **The star map** (`src/components/StarMap.svelte`, drawn by `src/lib/map.ts`) is a picture of the lists under it, on the Sky page. A plan is a star: with each proof it shines more and goes nearer to the hole. When all is proven it stays there and shines in full. Only records cross the horizon. The code that draws is a file of its own that loads after the lists. Without it there is no map, and all the rest works. It shows the 36 most important stars (14 on a small screen) and the number of the others. It draws only while it can be seen, at half the frames while nobody points at it, and comes to rest after 12 seconds: then it asks for no frame at all. When time is stopped, or with `prefers-reduced-motion`, only when something changed. For the keyboard it is one stop: the arrow keys go from star to star.
- **The connection** is mentioned only when it is not fine: a word in the header ("Light arriving…", "Reaching out…", "Out of reach", "Old light") and, except for the first, a message that can be closed. The word opens the message again.
- **Writes** go through `src/lib/submission.svelte.ts`, which keeps the key of a write until the server has answered. `useAct` in `src/lib/act.svelte.ts` is what pages use: one write at a time, the reason when it was refused, and "Send it again" when no answer came. A page that is left gives its write up.
- **A decision is about what was read.** `Seen` keeps the exact version that is on the screen. When it changes, the buttons make way for "Look again". Approving a plan and letting a task cross without proof have no version of the content in their address, so the page reads it once more right before.
- **The light of a result** (`src/components/Seen.svelte`) has a window of its own, from a probe and from a planet of a star. A list says only that there is light and of which kind. The bytes are asked for when the window opens and stay in the memory of the page. Text is shown as text with its marks, a picture only as PNG, JPEG or WebP.
- **Lists** (`src/components/Rows.svelte`) start short. A row that has the focus or is open stays, also when it moves or others come before it.
- **Requests:** a page reads whole lists, never one thing for each row. Tags in `src/lib/connection.svelte.ts` say what an event makes stale.

## Two builds

| | `dist/` | `dist-mock/` |
|---|---|---|
| Entry | `src/main.ts` | `src/mock/main.ts` |
| Data | the real server, `src/lib/server.ts` | simulated, `src/mock/` |
| Mock controls, "Made-up sky" badge and door | not in the files | yes |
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
- `cache` is `immutable` for `assets/<name>-<8 characters>.js`, `.css` and `.woff2` (and for icons named `*.v<number>.png`, of which there are none), otherwise `revalidate`.
- `csp: "strict"` says that the build works under the strict policy. `ci/check-dist.mjs` requires it. The server always sends that policy.
- `dist/` holds nothing else. Rows are sorted by path, and the manifest is written last.
- `sw.js` is the last file to be made: it holds the list of all the others. `tests/worker.spec.ts` runs `ci/check-dist.mjs` on this folder.

## Without a connection

`sw.js` keeps the files of the app on the device. The rules are in the REST contract §6.9. `fillWorker` in `scripts/manifest.mjs` writes three values into it: the list of files, which of them are asked from the server first, and the name of the cache, which changes with any change to any file.

- **Asked from the server first:** the page, the web manifest and the icons. The copy on the device is used when the request fails, on 502, 503 and 504, and after 3 seconds. **From the device first:** files with a hash in the name.
- **Written only when it is installed:** all files or none. Files of an older version go when no page uses the older worker any more, or after a page handed over. 502, 503 and 504 are what a proxy answers while the server behind it is stopped.
- **Taking over early.** A tab of the old UI loads itself again as soon as another worker answers for it, and what is typed in it is lost. So the worker takes over early only from one of its own kind, which answers a question that the worker of the old UI does not know (`DELIVER_FILES`). This word and `DELIVER_TAKE_OVER` are older than the name NovaLit and stay: a page or a worker of 0.2.0-beta.3 knows no other, and with new words it would never hand over. No answer in 1.5 seconds counts as old: then the browser changes the worker when all tabs are closed. The caches say nothing about this, because they can be deleted under a worker that goes on. The old page asks with a word of its own, `DELIVER_SKIP_WAITING`: no answer to that.
- **Never touched:** everything that is not in the list, so the API, the event stream, writes, requests with a token, and `sw.js` itself.
- **A new version** (`src/lib/updates.svelte.ts`) is looked for on each load and each time the event stream comes back, because a server that is replaced drops it. The next load always shows it. A page that is open goes on with its own version and says "A new dawn is ready". Nothing is loaded again unless somebody presses the button.
- **The message waits** until the project is open and healthy: the stream is open, everything on the page was read after that, and nothing is out of date. Closing the message about the connection does not change that. It also waits while a write is under way or got no answer (`updates.safe`), because the key that makes sending it again safe is only in this page. Giving up the write ends the wait.
- **Nothing from the projects is kept.** Without the server a new page says "You are out of reach" and has the button "Reach out again". A page that was open keeps what it shows, and says how old it is. Lists that earlier versions saved on the device are deleted (`src/lib/old-ui.ts`).
- **What has the old name of the product.** Up to 0.2.0-beta.3 the caches were called `deliver-shell-…` and the key of a tab `deliver.token`. The worker deletes the caches of both names when it takes over, and the page moves the key to `novalit.token` at its start, so nobody signs in again and nothing stays under the old name.
- **A server that takes requests but never answers:** the page is there after 3 seconds, and 3 seconds later it says "It is very quiet". It goes on asking. After 30 seconds the request is given up, and it says "You are out of reach" with "Reach out again".

## Text that looks different from what a program reads

`src/lib/marks.ts` finds it and `Marked.svelte` shows it. Use it for every text that somebody else wrote: a submitted file, its name and address, the words of an agent. Only marks are added. The characters stay in the page, so copying gives the exact text. Each mark has a visible word or box, a title, and the same words for screen readers (`role="img"` with a name), at its place in the line.

**Hidden characters** (the mark says "hidden", or "direction"; several in a row share one mark with their number):

- "direction": U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069 (Unicode `Bidi_Control`).
- "hidden": every other character of these kinds: control characters (`Cc`: U+0000 to U+001F, U+007F to U+009F), format characters (`Cf`: among them U+00AD, U+200B to U+200D, U+2060 to U+2064, U+206A to U+206F, U+FEFF, U+FFF9 to U+FFFB, U+E0001, U+E0020 to U+E007F), everything else that is `Default_Ignorable_Code_Point` (among them U+034F, U+115F, U+1160, U+3164, U+FFA0, U+FE00 to U+FE0F, U+E0100 to U+E01EF), U+2028 and U+2029.
- Not marked: tab, line break, U+000D at the end of a line (Windows files), and one U+FE0F right after a picture sign such as U+26A0, because it only asks for the coloured form.

**A letter from another alphabet** is marked only when one word mixes alphabets. A word is letters, accents and digits in a row; a hidden character does not end it but is always a mark of its own and never a part of a letter, and the letter of a written `\n`, `\t`, `\r`, `\b`, `\f` or `\v` is no part of it. Only Latin, Greek, Cyrillic, Armenian and Cherokee count. The alphabet with most letters in the word is its own, at a tie the first in that list. The letters of the others are marked.

**Every place is marked.** There is no limit, so no number of harmless characters can hide one that matters. Characters that change the reading direction are counted first and with their lines, apart from the others: "This text has 2 hidden characters that change the reading direction, in line 1,202. It also has 7,200 other hidden characters."

What this does not find: a whole word in another alphabet, look-alikes inside one alphabet (`l` and `I`), wide or mathematical letters, unusual spaces such as U+00A0, and letters that are written right to left by nature, such as Hebrew, which still order themselves inside their own line. A few harmless things are marked too: "Δt", the invisible joiner inside some family pictures, and some rare Arabic signs for numbers.

The text is isolated: each line runs left to right on its own, and quoted texts cannot change places. So nothing in it can turn the words around it.

**A long text has pages** (`src/lib/pages.ts`). A page has at most 500 lines and 20,000 characters. A line that is longer has pages of its own ("Line 1 of 1, part 2 of 14"). Together the pages are the text, character by character.

## Contract tests

`npm run test:server` starts `../target/debug/novalit` (or `NOVALIT_BIN`) with a database, token, home folder and port of its own, and removes them afterwards. The client runs against it directly, and the shipped app runs in a browser with it behind.

`owner.spec.ts` does everything that the owner can do, in the browser.

## Size

For the first visit, see `ci/ui-shell.json` for the gzip and Brotli sizes of the HTML, styles and JavaScript. The service worker and the font load separately. The code of the star map is counted too, although it comes after the page.

Svelte carries about 5 kB of messages for developers. `noDevText` in `scripts/build.mjs` takes them out, because esbuild does not see by itself that they are never used. When an update of Svelte writes its `DEV` switch in another way, the build stops and says so.
