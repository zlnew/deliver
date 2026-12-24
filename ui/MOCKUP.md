# Deliver UI mockup (Opus)

A clickable version of the Deliver web UI. All data is made up and lives in the browser. Nothing here talks to a real server.

## Try it

**What it is.** AI agents do work, such as writing refund rules. Deliver checks that work and asks a person when something needs a decision. This is a practice copy with a made-up company, so you cannot break anything.

**If someone sent you a link,** open it and go to step 4.

**If you have the folder on your computer:**

1. Install [Node.js](https://nodejs.org) if you do not have it.
2. Open a terminal in the `ui-mockup` folder and run this line:
   ```sh
   npm ci && npm run build && npm run serve
   ```
3. Open the address it prints, for example `http://127.0.0.1:7491`.
4. Press **Open the demo**. There is no password. A short tour opens, and you can skip it.

**What to click first:**

1. In **Review**, open "Set midnight cutoff". An agent has a question for you. Press **Answer the question**, type an answer and send it.
2. Open "Stop refunds over the limit". A check failed. Press **Make a decision** to see what you can do about it.
3. Open **Records** to see the proof of finished work.

If you do not know a word, press the small "i" next to it, or press **Help** for the full list. Reload the page to start over.

## Run it from the source

| Command | Does |
|---|---|
| `npm run serve` | Serves `dist/` on port 7491 |
| `npm run check` | svelte-check (warnings fail) and `tsc`, on TypeScript 7 |
| `npm run build` | `dist/` with hashed files, icons and `sizes.json` |
| `npm test` | Playwright tests, port 7492 |
| `npm run shoot` | All screenshots, axe and overflow checks, port 7493. `npm run shoot -- attention` does one group |

`PORT` (7491 to 7499) and `HOST` change the address. `HOST=0.0.0.0` lets a phone on the same network open it. Playwright needs its Chromium installed.

**Sign-in:** "Open the demo", or any text as the access token. The token `expired` is refused, to show that state.

**Dev panel:** Alt+D, or open `/?dev=1`. It sets latency, fails the next request, sends a 401, goes offline, cuts the connection once, emits an event, breaks the next write, and switches scenario. "Files do not match" gives every readable file a wrong fingerprint. The same settings work in the URL: `/?scenario=large&latency=1500`, `offline=1`, `auth=0` (server without a token).

## What changed in round 4

- **The "Live" light is gone.** While everything works, the page says nothing about the connection. A word appears in the top bar only when something is wrong: "Updating…", "Reconnecting…", "Offline" or "Out of date". Except for the short "Updating…", a message over the page says what you can still do.
- **A button that the connection switches off says why, right next to it.** Nothing on the page moves when a state appears or goes away.
- **"The submitted file"** is a section of its own in a review, a task and a receipt: what the agent says it did, the facts, the fingerprint, and the content.
- **Deliver compares the file with its fingerprint.** If they differ, nobody can approve, and the page says why.
- **Files travel compressed.** The first load is 88 KiB instead of 308 KiB. See "Where the size goes".
- **Sign-out moved** to Help, "Connection and sign-out". It used to sit behind the "Live" light.
- **Fixed on the way:** a link to a review or task that does not exist never finished connecting. "Demo" was missing on phones. In the side menu with 200% text, the counters ran over the names.

| State | When | Top bar | Message over the page | Deciding |
|---|---|---|---|---|
| Healthy | Connected, and everything on screen was read after that | nothing | nothing | on |
| Updating | Reading again takes longer than 150 ms | Updating… | none | off, with the reason |
| Reconnecting | The connection dropped. Deliver tries again after 1 second | Reconnecting… | What you can still do | off, with the reason |
| Offline | The new try failed too, or the device has no network | Offline | "You can read what is saved, but you cannot decide until you are back", and "Reconnect" | off, with the reason |
| Out of date | The server is there, but an update failed | Out of date | "This page may be out of date", and "Try again" | on. The server refuses if somebody was faster |

## What changed in round 3

- **No word names an audience or a department** any more, in the UI, the words list, the sample data or the exported report. Codes are explained by what they are.
- **No raw code by default.** Every block became labelled rows. Where the exact text helps, a "Show exact ..." button opens a viewer with colours, line numbers, Copy, folding and its own sideways scroll.
- **Every text was read as a newcomer.** [UX-AUDIT.md](UX-AUDIT.md) has the question and the answer for each screen, and the seven kinds of question that remain.
- **Name first, number second:** "Stop refunds over the limit", then "Task number TASK-002".
- **The coloured check bars have a colour key**, and each row says "2 of 3 checks passed".
- **Fingerprints are short,** with Copy and an explanation.
- **Newest versions of everything,** TypeScript 7.1.2 included. See "Dependency freshness".
- **Fixed on the way:** an "i" text could close by itself right after it opened. A missing reference showed a bare code. "Connected" and "Unavailable" had no explanation. The sample notification did not match its own message list.

### Where the code blocks went

| Was | Is now |
|---|---|
| History entry: raw text | Rows: what happened, about, done by, time. "Show exact record" |
| "Technical details" on a task or review | Removed. Everything in it was already on the page in words |
| "Technical details" on a decided review | Rows: task, why it stopped, decision, comment, decided by, time |
| Receipt: address, long codes, raw text | Rows with short codes and Copy. "Show exact record" |
| File address and full fingerprint | Rows: file name, address, short fingerprint, both with Copy |
| Decision dialog: full fingerprint | Rows: file, short fingerprint |
| Reference: address and full fingerprint | Rows: document, version, added, address, fingerprint |
| Message list: raw event names | "Receipt issued: Sign off refund letters", a label, number of tries. "Show exact message" |
| Notification: raw settings | Rows. "Signing key: Set. Every message is marked with it" |
| System health: raw text | Three rows, each with a sentence |
| Exported report: raw text | Summary rows. "Show exact text" |
| "No projects yet": command | Viewer with a caption and Copy |

## What changed in round 2

- **Plain words** on every screen, 18 of them explained in place and in Help.
- **"Open the demo"**, and a tour of four short steps that opens once.
- **Every item says why it stopped and what people usually do next.** Every decision shows what will happen before it is saved.
- **Phones:** dialogs are bottom sheets, main actions stay at the bottom edge, and landscape and 200% text work.
- **One spacing scale** and slightly larger text.
- **Overview no longer moves while it loads.**
- **Fixed from round 1:** the offline copy was never saved, so an offline start always said "nothing is saved". It now shows the saved list.

## Architecture

```
views/ + components/ -> lib/query -> lib/resources -> Api (lib/api.ts) <- mock/
```

- **`Api`** (`src/lib/api.ts`) is one interface with one method per endpoint, plus `openEvents` for the live stream. Errors are always an `ApiError` with a code. `main.ts` installs the mock. A real fetch client with the same shape replaces it without touching a view. The mock is a separate chunk.
- **State.** Server data lives in a query cache (`query.svelte.ts`). Everything else is a few small rune classes: session, router, connection, submission, UI. There is no global store.
- **Router** (`router.svelte.ts`): `#/{project}/{view}/{path}?filters`. Selection and filters are in the URL, so reload, Back and links all work. Typing in a filter replaces the history entry.
- **Connection.** Healthy means the stream is open *and* every visible resource was answered again after it opened. Writes are allowed only then. `notice.svelte.ts` turns that into the four states above, with a delay so that nothing flickers. An event marks resources stale by tag, and only visible ones reload.
- **Writes** (`submission.svelte.ts`). One idempotency key per intent. If no answer comes back, the key is kept and a pending banner offers "Check again" and "Send again". Nothing is resent by itself.

### How a view loads data

```svelte
const tasks = useQuery(() => tasksQuery(slug));
<QueryView query={tasks.current} what="tasks">
  {#snippet skeleton()}<Skeleton shape="rows" />{/snippet}
  {#snippet children(rows)} ... {/snippet}
</QueryView>
```

| Situation | What `QueryView` shows |
|---|---|
| No data, under 150 ms | Reserved space |
| No data, over 150 ms | Skeleton fades in, in that same space |
| No data, failed | Cause and "Try again" |
| Data, refresh failed | The old data stays, and the state "Out of date" appears |
| Offline | Data stays, the state "Offline" appears, writes are disabled with a reason |

### Transitions

- Each page is its own scroll container (`Pane`), stacked in one grid cell. Old and new pages crossfade without affecting each other's height or scroll.
- On narrow screens the detail slides over the list. The list stays mounted under it, so Back returns to the same scroll position with focus on the same row.
- Three durations (110, 180, 240 ms) and one easing. Reduced motion sets them all to 0.
- Hovering or pressing a link starts its load early.
- Lists are keyed, so a live event does not reset scroll, focus or an open row.

### Added in round 2

| Part | How it works |
|---|---|
| Words | `lib/glossary.ts` is the only source. `Info.svelte` (the "i" button) and `HelpDialog.svelte` both read it |
| Tour | `GuideDialog.svelte`. `localStorage` remembers that it was seen |
| Demo sign-in | `client.demoToken` is set by the mock. A real client leaves it empty, and the demo button, the "Demo" tag and the demo texts disappear |
| Bottom sheets | `Dialog.svelte`, below 768 px wide or 480 px high. Back, Escape, the X and a tap outside close it. A tap outside does nothing once you have typed something |
| Main action | `ActionBar.svelte` and the footer of `Ticket.svelte`. The page keeps scroll room for them, so a focused row is never hidden |
| Large text | Container queries in `rem`, so the layout follows text size as well as screen width |
| Spacing | `--sp1` to `--sp7`: 4, 8, 12, 16, 24, 32, 48. Exceptions: 2 px inside label and value pairs, and the dev panel |

## Decisions

| Decision | Why |
|---|---|
| Sections renamed: Attention is Review, Ledger is Records, Pulse is Overview | The old names need explaining. **The URLs did not change** |
| Codes such as `TASK-002` stay, small, after the name and with their kind | They tell two things with almost the same name apart, and search finds them |
| Exact text opens only on request | The rows say the same in words. The exact text is there to compare or to pass on |
| No UI text says who a word or a section is for | People need to know what a thing is, not who uses it |
| Zero is not shown in the menu | An empty section needs no number |
| The confirm step repeats the action: "Reject the work", never "OK" | You can read the button alone and know what it does |
| Approve anyway, reject and stop are red and never preselected | A person should choose something risky on purpose |
| "Answer the question" goes straight to the text box | It is the usual next step. The rest is under "Other choices" |
| Messages appear at the top | At the bottom they covered the main action |
| No swipe handle on sheets | A handle promises a gesture that is not built. There is an X instead |
| Offline copy only when the server needs no token | Private data should not outlive the session |
| Unavailable decisions stay visible with the reason | Otherwise people wonder where "Approve" went |
| An open confirmation closes if its item changes | You must not confirm something you did not read |
| Wide screens keep the item you are reading | A more urgent item arriving does not swap the page |
| esbuild with `esbuild-svelte` | Vite was not needed |
| TypeScript 7.1.2 with `@sveltejs/ts-content-mapper` | Newest versions were asked for. TypeScript 7 cannot read `.svelte` files without this package |

### Words

| Also called | The UI says |
|---|---|
| acceptance check, criterion, gate | Check |
| attestation | Check result |
| delivery grant | Receipt |
| hash chain | Receipt chain |
| spec drift | Spec changed |
| repin | Update to latest spec |
| override | Approve anyway |
| webhook | Notification |
| outbox | Message list |
| SHA-256 hash | Fingerprint |
| request revision | Ask for changes |
| cancel | Stop this task |
| dispatched, submitted, evaluating | Started, Handed in, Being checked |

"Spec", "Task", "Requirement" and "Reference" keep their names and are explained.

### Added in round 3

| Part | How it works |
|---|---|
| Exact text | `lib/highlight.ts` splits the text into names, texts, numbers, words and marks. `CodeView.svelte` shows it, `Exact.svelte` is the button around it and builds nothing until it is opened |
| Rows | `lib/facts.ts` turns an event into labelled rows, `Facts.svelte` shows them |
| Numbers | `Key.svelte` writes "Task number TASK-002". `lib/titles.svelte.ts` finds the name that belongs to a number |
| Copy | `CopyButton.svelte`, with a fallback for browsers that refuse the clipboard |
| Colour key | `Legend.svelte`, above every list with check bars |

### Added in round 4

| Part | How it works |
|---|---|
| Connection states | `ConnectionNotice.svelte` is the message, `StatusWord.svelte` the word with its reserved room, `Why.svelte` the reason next to a button |
| Screen readers | One polite region in `App.svelte` says each change once |
| Submitted file | `SubmittedFile.svelte`, used in the review, the task and the receipt. In a receipt it loads when opened |
| Fingerprint check | The mock computes SHA-256 from the text with the browser's Web Crypto. Browsers offer that only on https and localhost, so there is a small fallback in `mock/files.ts` |
| Block on a mismatch | `lib/domain.ts` for the choices, and the mock server refuses as well |

## Proposed API addition: submitted file content

The REST contract has the address and the fingerprint of a file, but not its content, size or kind. In `types.ts` these are marked `EXT`. What it would need:

1. The agent may send a text copy of the file with its submission. The copy is optional.
2. The server computes the SHA-256 of that copy and refuses the submission if it is not equal to `artifact_hash`. The error code `ARTIFACT_HASH_MISMATCH` is already in the contract.
3. There is a size limit for the copy.
4. The content is served as plain text only. It is never rendered as HTML.

The agent's own summary is not new: `task_submit_artifact` already accepts and stores it. It only has to be returned with the task.

If the server checks every copy when it arrives, a mismatch can only mean that the stored copy changed later.

### Sample files

| Review or task | File | Shows |
|---|---|---|
| Check regional refund limits | `refund-limits.json` | JSON |
| Stop refunds over the limit | `refund-limit-rule.ts` | Code, and "Changed since the check of ..." |
| Pay out large refunds | `large-refunds.csv` | First 200 lines of 4,120 |
| Explain partial refunds | `partial-refunds.md` | Markdown as plain text |
| Set midnight cutoff | `midnight-cutoff.txt` | A web address with "Open" |
| Confirm refund wording | `refund-wording.md` | **The fingerprint does not match** |
| Attach card network receipts | a long `.xlsx` name | Cannot be previewed |
| Task `TASK-006` | `policy-notes.pdf` | "This file is a PDF and cannot be previewed here" |

## Research notes

No code or assets were copied. The round 3 sources were read as search results, not as full pages.

| Source | What it changed here |
|---|---|
| [GOV.UK: Writing for GOV.UK](https://www.gov.uk/guidance/content-design/writing-for-gov-uk), [ONS: Plain language](https://service-manual.ons.gov.uk/content/writing-for-users/plain-language) | A needed technical word is fine if it is explained where it is used. Hence the "i" buttons, not only a word list |
| [NN/g: Bottom sheets](https://www.nngroup.com/articles/bottom-sheet/) | Back closes a sheet, there is a visible X, and a sheet never opens a second sheet. Inside a dialog the "i" has no "See all words" link |
| [NN/g: Confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/), [Primer: Confirmation dialog](https://primer.style/product/components/confirmation-dialog/guidelines) | The "What happens" box, buttons named after the action ("Keep the task" / "Stop this task"), and no preselected risky choice |
| [NN/g: Onboarding tutorials](https://www.nngroup.com/articles/onboarding-tutorials/), [NN/g: Mobile tutorials](https://www.nngroup.com/articles/mobile-tutorials/) | People skip tutorials. The tour is four steps, skippable, shown once and reopened from Help. In-place help does most of the work |
| [Inclusive Components: Tooltips and toggletips](https://inclusive-components.design/tooltips-toggletips/) | Explanations open on click, not on hover, so they work by touch and keyboard |
| [WCAG 2.2: Focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured.html) | Scroll room behind the sticky action bars |
| [MDN: closedBy](https://developer.mozilla.org/docs/Web/API/HTMLDialogElement/closedBy), [Chrome: Light dismiss a dialog](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-behaviors/light-dismiss-a-dialog) | Native closing on an outside tap, with a fallback for browsers without it. This removed the `svelte-ignore` |
| Round 3: [W3C: Scrollable content is keyboard accessible](https://www.w3.org/WAI/standards-guidelines/act/rules/0ssw9k), [Deque: Scrollable region](https://dequeuniversity.com/rules/axe/4.11/scrollable-region-focusable), [Adrian Roselli: Keyboard-only scrolling areas](https://adrianroselli.com/2022/06/keyboard-only-scrolling-areas.html) | The viewer has a name, and it is a Tab stop only while it really scrolls |
| Round 3: [Carbon: Code snippet](https://carbondesignsystem.com/components/code-snippet/usage/), [Chrome: Copy button](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/copy-button), [matklad: Against horizontal scroll](https://matklad.github.io/2025/04/22/horizontal-scroll.html) | Copy stays visible above the text, never over it. "Show all 16 lines". Rows come first, and a line says when to scroll sideways |
| Round 3: [a11y-syntax-highlighting](https://www.npmjs.com/package/a11y-syntax-highlighting), [Dracula specification](https://draculatheme.com/spec) | 4.5:1 for every colour, measured by a test. No meaning depends on colour |
| Round 3: [ENS: Design guidelines](https://docs.ens.domains/web/design), [Web3 design principles](https://medium.com/@lyricalpolymath/web3-design-principles-f21db2f240c1) | Name before code. Both ends of a long code, and Copy takes all of it |

## What I would change in the design pack

1. **Fields the UI needs but the contract does not have** (marked `EXT` in `src/lib/types.ts`): gate states and task title on list rows, spec revisions on the spec row, and a count of draft specs. Without them each row needs its own request.
2. **Events:** newest first, with search on the server. Today the UI reads every page and reverses it.
3. **Live stream:** a way to start from "now", so the first connect does not replay history.
4. **Approving a spec:** an endpoint that says which tasks it affects before you confirm.
5. **Compression:** I found no code in `deliver-server` that compresses its answers. Store the packed files next to the originals, as this build does, and pick by `accept-encoding`. It saves far more than splitting the code.
6. **Decision dialog:** describe it as a list of choices, not a select. Drop the one-option select for "Update to latest spec".
7. **Wide detail panel:** say that it scrolls by itself, so the decision buttons are always on screen.
8. **Report:** the server writes the exported file. Its wording should follow the same words as the UI. The mock shows a proposal.
9. **Messages:** the contract does not say what the body of a message looks like. The mock assumes that it equals the event record.
10. **File content:** see "Proposed API addition". It answers "what am I approving?" better than an address that a browser can open.
11. **Message list:** the UI names the task in each message, so the message list needs the task title.

## Dependency freshness

Checked on 2026-12-24 with `npm view <package> version`, `npm outdated`, `npm audit` and `npm audit signatures`.

| Package | Version | Newest on the registry |
|---|---|---|
| svelte | 5.63.0 | 5.63.0 |
| typescript | 7.1.2 | 7.1.2 |
| @sveltejs/ts-content-mapper | 0.2.2 | 0.2.2 |
| svelte-check | 4.8.2 | 4.8.2 |
| esbuild | 0.28.2 | 0.28.2 |
| esbuild-svelte | 0.9.5 | 0.9.5 |
| @playwright/test | 1.66.1 | 1.66.1 |
| axe-core | 4.14.1 | 4.14.1 |

`npm outdated`: nothing. `npm audit`: 0 vulnerabilities at every level. `npm audit signatures`: 40 packages with a verified registry signature, 18 of them also with a verified build record. `npm ci` runs clean.

**What TypeScript 7 costs.** `@sveltejs/ts-content-mapper` is new. It comes from the **Svelte project** (`github.com/sveltejs/language-tools`), not from the TypeScript project. It lets TypeScript 7 read `.svelte` files. It runs only during `npm run check`, never in the browser. `tsc` needs the flag `--runExternalCode` to allow it. svelte-check still calls its TypeScript 7 support experimental.

The lockfile went from **59 to 85 packages**. The 26 new ones:

- The mapper and what it needs: `@sveltejs/ts-content-mapper` 0.2.2, `svelte2tsx` 0.7.68, `vscode-jsonrpc` 8.2.1, `dedent-js` 1.0.1, `scule` 1.3.0.
- TypeScript itself, one program per system, and only the matching one is installed: `@typescript/typescript-*` 7.1.2 for aix-ppc64, android-arm64, darwin-arm64, darwin-x64, freebsd-arm64, freebsd-x64, linux-arm, linux-arm64, linux-loong64, linux-mips64el, linux-ppc64, linux-riscv64, linux-s390x, linux-x64, netbsd-arm64, netbsd-x64, openbsd-arm64, openbsd-x64, sunos-x64, win32-arm64, win32-x64.

None of the 26 has an install script. `esbuild` has one, as before.

## Evidence

Artifact folder: `.archive/artifacts/deliver-ui-ui-mockup-opus/` in the personal workspace. `index.md` lists 499 screenshots. `axe.json` has the axe results: 244 pages at 390 and 1440 wide, 0 with violations. `text-inventory.txt` is from round 3.

Every state is shot at 390, 820 and 1440. The main screens are also shot at 360, 412, 768 and 1280, on a phone in landscape, and with 200% text. The file section and the connection states are also shot at 360 with 200% text.

Tests: 79 passed, about 40 s. 61 are from rounds 1 to 3, and 18 are new. No older test was removed or skipped. The new ones check, among other things:

- nothing is said while all is well, and ordinary loading never flashes a word
- each state appears, is announced once, and goes away
- nothing moves at 360, 390 and 1440, in a page and in a dialog, compared element by element
- the fingerprint is computed a second time by the test itself
- a mismatch blocks approving in the page and in the mock server

### Where the size goes

| File | Round 3 gzip | Round 4 gzip | Round 4 brotli |
|---|---:|---:|---:|
| `index.html` | 478 | 479 | 338 |
| `main-*.js` | 51,783 | 55,444 | 46,168 |
| `chunk-*.js` (Svelte runtime and shared code) | 39,214 | 39,539 | 35,186 |
| `main-*.css` | 9,640 | 9,803 | 8,833 |
| **App shell** | **101,115 (98.7 KiB)** | **105,265 (102.8 KiB)** | **90,525 (88.4 KiB)** |
| Mock only, two files | 14,141 (13.8 KiB) | 17,418 (17.0 KiB) | 15,213 (14.9 KiB) |

| Part of the app shell | KiB gzip |
|---|---:|
| Svelte runtime | 35.2 |
| Views (Review, Specs, Tasks, Records, Overview, sign-in) | 19.7 |
| Shared components | 15.2 |
| CSS | 9.6 |
| Logic and words in `src/lib` | 8.2 |
| Dialogs | 6.8 |
| Help, tour and word list | 4.5 |
| `App.svelte` and `main.ts` | 2.1 |
| Highlighter and code viewer | 1.0 |

The parts are each module's share of its file, so they are close, not exact. They leave out `index.html`.

**Done: compression.** The files used to travel unpacked. `npm run build` now writes a `.br` and a `.gz` next to each file, and `npm run serve` sends the best one the browser accepts. That takes the first load from 308 to 88 KiB, and nothing changes for the person using it. A server that was started before this change keeps sending the unpacked files until it is started again.

**Left alone on purpose:**

- **Help, the tour and the word list on demand:** 4.5 KiB. Too small to be worth a wait, and Help must open without a connection.
- **Dialogs on demand:** 6.8 KiB, and it puts a wait exactly where somebody decides.
- **Views on demand:** this could save more than 10 KiB on the first load. But then a section that was never opened cannot open after the connection drops, unless all of them load right after the start. Then the total is the same.
- **The highlighter and viewer:** 1 KiB.
- **The Svelte runtime:** a third of everything, and it comes with the choice of Svelte.

## Known gaps

- **With 200% text on a 360 px phone** the offline message covers part of the page, and can cover the reason next to the button. Close it to see what is under it.
- **The messages have not been heard in a real screen reader.** The test checks what the region says, not how it sounds.
- **Nobody outside has tried it.** The audit is one reader's judgement.
- **Seven kinds of question remain.** They are at the end of [UX-AUDIT.md](UX-AUDIT.md).
- **The "i" can wrap to a line of its own** when the sentence before it fills the line exactly. Seen in four places.
- **The viewer has not been used with a screen reader.** Names, focus and contrast are tested.
- **Checked in Chromium only,** with emulated phones. Not tried on a real phone, or in Safari or Firefox.
- **Safe-area insets** are in the CSS but not seen on a device with a notch.
- **Overview can still move a little** when a title in "Waiting for you" needs two lines, for example at 360 px. The skeleton assumes one line.
- **No service worker.** The page itself does not start without a connection to its host.
- **Long lists are not virtualised.** Tested with 260 rows only.
- **The mock is not the server.** It follows the documented shapes, but was not compared with the real API.

## Self-assessment, round 4

| # | Point | State | Note |
|---|---|---|---|
| 1 | Connection only when it matters | done | Four states, tested. See the gap about 200% text |
| 2 | The submitted file | done | Eight kinds of sample. The content needs an addition to the API |
| 3 | Size | done | Compression only. The rest was measured and left |
| | Zero confusion | partial | Every new text was read, but no newcomer has tested it |
