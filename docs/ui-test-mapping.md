# Where the tests of the old UI went

The old UI (`ui/`) had 189 tests, a helper and a checklist for a person. This page says for each of them which test of the new UI (`ui-next/`) proves the same now, or why nothing has to any more. It belongs to section 13 of the design of the web UI v1.1.

- A name in the second column is a test in `ui-next/tests/`, or a Rust test when it starts with `crates/`. Names after `visual/visual.spec.ts` are pictures.
- "Retired" means that no test takes its place. The note says why.
- "Card" means that another card has it.
- `${…}` in a name is filled in by the test, for example with a width.

The list of old tests is not written by hand: `node ui-next/scripts/test-mapping.mjs` reads it from the old files. It fails when a test has no row, a row has no place or no reason, or a new test that is named here does not exist. `npm test` runs it too.

| Old file | A new test | Another card | Retired |
|---|---:|---:|---:|
| `ui/e2e/accessibility.spec.ts` | 14 | 0 | 0 |
| `ui/e2e/decisions.spec.ts` | 26 | 0 | 0 |
| `ui/e2e/isolation.spec.ts` | 2 | 0 | 0 |
| `ui/e2e/journeys.spec.ts` | 1 | 0 | 0 |
| `ui/e2e/keyed-order.spec.ts` | 3 | 0 | 0 |
| `ui/e2e/layout.spec.ts` | 15 | 0 | 1 |
| `ui/e2e/live-gate.spec.ts` | 16 | 0 | 1 |
| `ui/e2e/mobile.spec.ts` | 8 | 0 | 0 |
| `ui/e2e/offline.spec.ts` | 0 | 13 | 0 |
| `ui/e2e/serve-helper.mjs` | 0 | 0 | 1 |
| `ui/tests/budgets.test.mjs` | 17 | 0 | 31 |
| `ui/tests/perf.test.mjs` | 0 | 13 | 0 |
| `ui/tests/reducer.test.ts` | 16 | 0 | 0 |
| `ui/tests/review.test.ts` | 12 | 0 | 0 |
| `ui/tests/walkthrough.md` | 0 | 1 | 0 |
| All | 130 | 27 | 34 |

A row that has a new test and also a card is counted under "A new test".

## ui/e2e/accessibility.spec.ts (14)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-026 axe reports zero violations on all five views at three sizes (REQ-DLV-026) | `access.spec.ts`: axe finds nothing on the five views, a detail and the windows at ${width} | Also a detail and eight windows. |
| AC-DLV-026 composited text contrast >=4.5:1 on all five views (REQ-DLV-026) | `access.spec.ts`: text has enough contrast on every view and in every window | Also in every window. |
| AC-DLV-026 composited contrast holds while a write is in flight (REQ-DLV-026) | `access.spec.ts`: text stays readable while a decision is being saved, and the window cannot be closed then | Buttons that are switched off are left out: the contrast rule does not count them (WCAG 1.4.3). |
| AC-DLV-026 focus indicator is >=3:1 against its backdrop (REQ-DLV-026) | `access.spec.ts`: the mark around the focused control is thick and bright enough, all the way through a page | 25 controls in a row instead of two. |
| AC-DLV-026 every interactive control is >=44x44 on the touch viewport (REQ-DLV-026) | `access.spec.ts`: every control in a window is big enough for a finger and nothing is wider than a small phone<br>`smoke.spec.ts`: no sideways scroll, 44px targets and a whole dock at ${width} |  |
| AC-DLV-026 keyboard-only decision: tab to action, confirm via keyboard, focus restored (REQ-DLV-026) | `access.spec.ts`: a decision with the keyboard alone: the focus stays in the window and goes on to the list |  |
| AC-DLV-026 Escape closes the confirmation dialog and restores focus (REQ-DLV-026) | `access.spec.ts`: Escape closes a decision without saving, and the focus is back on the button |  |
| AC-DLV-026 every view is reachable and operable by keyboard alone (REQ-DLV-026) | `access.spec.ts`: every view can be reached and used with the keyboard alone |  |
| AC-DLV-026 200% zoom reflows without horizontal scroll and cancel still works (REQ-DLV-026) | `access.spec.ts`: at 200% zoom nothing runs off the side, and a window can be read and closed<br>`newcomer.spec.ts`: at 200% text every navigation label is full size, whole and on screen |  |
| AC-DLV-026 widths 360/430/768/1024 reflow without horizontal scroll (REQ-DLV-026) | `smoke.spec.ts`: no sideways scroll, 44px targets and a whole dock at ${width}<br>`access.spec.ts`: no view runs off the side at ${width} | 360 and 768 are in the first, 430 and 1024 in the second. |
| AC-DLV-026 prefers-reduced-motion disables non-essential animation and transition (REQ-DLV-026) | `access.spec.ts`: with less motion nothing moves on any view or in a window<br>`smoke.spec.ts`: page changes animate, and reduced motion removes that |  |
| AC-DLV-026 state is conveyed by words plus colour, never colour alone (REQ-DLV-026) | `access.spec.ts`: every state is a word, never only a colour |  |
| AC-DLV-026 no single key press or shortcut approves, dispatches or overrides (REQ-DLV-026) | `access.spec.ts`: no key and no combination of keys decides, starts or stops anything | All letters and ten combinations instead of eight keys. |
| AC-DLV-026 async updates use live regions and alerts, not silent changes (REQ-DLV-026) | `access.spec.ts`: a review that changes while somebody decides is said once to a screen reader<br>`connection.spec.ts`: a slow start shows "Updating", but is not announced as if something had been wrong | The new words are in the design. |

## ui/e2e/decisions.spec.ts (26)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-012 approve finishes complete evidence with confirm and review of pin/hash (REQ-DLV-012) | `server/carried.spec.ts`: approving sends exactly the decision, once, with a key of its own<br>`server/journeys.spec.ts`: resolve a review: approved once, with a receipt that the chain accepts | Against the real server. |
| AC-DLV-012 invalid APPROVE is disabled when a check failed (REQ-DLV-012) | `smoke.spec.ts`: an override is never preselected and needs a comment<br>`unit/domain.spec.ts`: a failed, missing or old result and an open question close approving, each with its reason, and open the override |  |
| AC-DLV-013 explicit override needs a comment, shows sealed reasons, never waives hash or drift (REQ-DLV-013) | `smoke.spec.ts`: an override is never preselected and needs a comment<br>`server/journeys.spec.ts`: resolve a review whose check failed: only "Approve anyway", and only with a comment<br>`unit/domain.spec.ts`: no file, or another file than the one shown: neither approving nor the override<br>`unit/domain.spec.ts`: an older version of the spec: only update or stop, whatever else is open | The receipt keeps the reasons; the server test reads them back. |
| AC-DLV-012 request revision returns claimed work to IN_PROGRESS (REQ-DLV-012) | `server/carried.spec.ts`: "${choice}" ends in ${state} and keeps the comment |  |
| AC-DLV-012 reject resolves as REJECTED (REQ-DLV-012) | `server/carried.spec.ts`: "${choice}" ends in ${state} and keeps the comment |  |
| AC-DLV-012 attention cancel resolves as CANCELED (REQ-DLV-012) | `server/carried.spec.ts`: "${choice}" ends in ${state} and keeps the comment |  |
| AC-DLV-006 drift allows only cancel or repin to latest approved rev with nonempty ac_keys (REQ-DLV-006) | `carried.spec.ts`: a task on an older version can be updated or stopped, nothing else<br>`carried.spec.ts`: updating to the latest spec needs at least one check<br>`smoke.spec.ts`: update to latest spec links the task to the approved revision<br>`unit/domain.spec.ts`: an older version of the spec: only update or stop, whatever else is open |  |
| AC-DLV-023 spec lineage diff and draft approve with impacted pins (REQ-DLV-023) | `carried.spec.ts`: a draft is compared with the version before it, rule by rule<br>`unit/domain.spec.ts`: two versions of a spec are compared by origin, not by number<br>`contract.spec.ts`: before a version is approved, exactly the tasks that will pause are named<br>`server/journeys.spec.ts`: the spec changes: the version is approved, the task pauses, and it is moved to the new version |  |
| AC-DLV-023 reference search and read-only excerpt dialog (REQ-DLV-023) | `carried.spec.ts`: a reference is found by a word, opens to read only, and Escape goes back to the list |  |
| AC-DLV-023 partial dispatch reports blocked separately and retains blocked selection (REQ-DLV-023) | `smoke.spec.ts`: dispatch reports started and waiting tasks apart, and keeps the waiting one selected |  |
| AC-DLV-023 task detail shows voided history and nonterminal cancel with reason (REQ-DLV-023) | `carried.spec.ts`: stopping a task needs a reason and keeps what the checks said before |  |
| AC-DLV-023 ledger chain verify ok and broken-key reporting (REQ-DLV-023) | `carried.spec.ts`: verifying the receipts says how many are good, and names the one that was changed |  |
| AC-DLV-023 audit search/filter and expandable JSON (REQ-DLV-023) | `contract.spec.ts`: the history is asked for page by page, newest first, and the server searches<br>`smoke.spec.ts`: a live event keeps scroll, focus and an open row | The server searches now. |
| AC-DLV-023 webhook controls: flush, retry_dead, delete confirm, secret never shown (REQ-DLV-023) | `carried.spec.ts`: messages: send the waiting ones, the failed ones, turn it off after asking, and never show the key |  |
| AC-DLV-023 pulse stats tiles, pending action, export preview and health (REQ-DLV-023) | `carried.spec.ts`: Overview: the four numbers are those of the project and lead to their lists, and the report is whole |  |
| AC-DLV-023 later cursor pages are covered by local filtering (REQ-DLV-023) | `carried.spec.ts`: the search looks through the whole list, also what the server sent on later pages<br>`server/client.spec.ts`: all pages are read, and none twice |  |
| AC-DLV-023/024 project switch resets selection, filters, dialogs and returns to Attention (REQ-DLV-023) | `carried.spec.ts`: another project starts clean: no ticks, no filter, no window |  |
| AC-DLV-024 offline decision attempt sends no request (REQ-DLV-024) | `server/journeys.spec.ts`: offline, then back: the page can be read, nothing can be decided, and what was missed is there |  |
| AC-DLV-024 uncertain POST stays pending, no auto retry, explicit retry reuses original key (REQ-DLV-024) | `smoke.spec.ts`: a lost request leaves a pending banner; sending again applies it once<br>`server/journeys.spec.ts`: a lost request: "Check again" says that nothing was saved, and sending again uses the same key | Second one against the real server, with the keys compared. |
| AC-DLV-024 conflicting SSE event dismisses an open confirmation and writes nothing (REQ-DLV-024) | `smoke.spec.ts`: a confirmation closes when the item changes underneath it |  |
| AC-DLV-024 retry of a pending decision is refused while Offline, then reuses the original key when Live (REQ-DLV-024) | `server/carried.spec.ts`: a decision without an answer: not sent again while offline, then once, with the same key |  |
| AC-DLV-024 retry of a pending decision is refused while Syncing, then reuses the original key when Live (REQ-DLV-024) | `carried.spec.ts`: a decision without an answer waits too: "Send again" is off until the page is up to date, and then works once | "Syncing" is called "Updating" now. |
| AC-DLV-023 leftover snapshot generic rows are pruned on the next live attention render (REQ-DLV-023) | `carried.spec.ts`: started offline with a saved list: it says so, and the real page takes its place when the server is back | There are no leftover rows to remove any more: the saved list is a page of its own. |
| AC-DLV-012 approve recomputes eligibility from the fresh slip and sends nothing when it turned ineligible (REQ-DLV-012) | `carried.spec.ts`: a review that got worse without an event: the server refuses, and the window says so<br>`contract.spec.ts`: the copy breaks while an approval is open: it cannot be confirmed, and the note is kept | Changed on purpose: the window no longer reads the review again before it sends. The server refuses, and the window shows why. A change that has an event closes the window before that. |
| AC-DLV-013 override dialog lists exactly the fresh sealed reasons, once (REQ-DLV-013) | `carried.spec.ts`: "Approve anyway" lists the open points of now, each once |  |
| AC-DLV-006 repin dialog is staled by spec.approved for its spec, not by unrelated events (REQ-DLV-006) | `carried.spec.ts`: a window about a spec closes when that spec changes, and stays when something else does |  |

## ui/e2e/isolation.spec.ts (2)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-024 boot 401 removes previously public summaries before cold offline | `carried.spec.ts`: the token is refused: the page signs out and forgets the lists that it had saved<br>Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a server that begins to ask for a token: the saved lists are deleted, and only public files stay | Covered by card deliver-ui-ui-offline-pwa for the start without a connection afterwards. |
| AC-DLV-027/024 hostile records remain text, authenticated offline is empty | `server/carried.spec.ts`: hostile text in every record stays text, asks no other host for anything, and nothing private is kept<br>`server/carried.spec.ts`: without the token the server says nothing: not a list, not the events, not a write<br>`crates/deliver-server/tests/isolation.rs`: ac_dlv_027_inert_data | The browser half is here. The half about the server (logs, errors, webhooks, command line, nothing is run) is the Rust test, which existed before. |

## ui/e2e/journeys.spec.ts (1)

| Old test | Now | Note |
|---|---|---|
| REQ/AC-DLV-011/014/020/024: offline snapshot, replay, review and approve on the real daemon | `server/journeys.spec.ts`: resolve a review: approved once, with a receipt that the chain accepts<br>`server/journeys.spec.ts`: offline, then back: the page can be read, nothing can be decided, and what was missed is there<br>`server/client.spec.ts`: stream: from a known position only what came after it<br>Card `deliver-ui-ui-offline-pwa` | Covered by card deliver-ui-ui-offline-pwa for the saved list. The rest is here, in three tests instead of one long one. |

## ui/e2e/keyed-order.spec.ts (3)

| Old test | Now | Note |
|---|---|---|
| W2 attention order after first row removed is exact and focus survives | `carried.spec.ts`: the first review leaves: the others keep their order, and the focus stays on its row |  |
| W2 attention reorder to [C,B] renders exactly [C,B] with focus kept | `carried.spec.ts`: another review becomes more urgent: the list is in its new order, and the focus stays on its row | Known gap, also in the mockup, which the old test did not look at: when the row with the focus is the one that moves, the focus is lost. The design (v1.1 section 6) says that a live event never resets it. `carried.spec.ts` has a test for it that is marked as failing. |
| W2 tasks order after first row removed is exact and focus survives | `carried.spec.ts`: a task leaves a filtered list: the others keep their order and the focus |  |

## ui/e2e/layout.spec.ts (16)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-023 desktop 1280x800 rail, cap, gutters, 36:64 master/detail with first match shown (REQ-DLV-023) | `visual/visual.spec.ts`: attention-1280, detail-failed-1280, tasks-detail-1280<br>`carried.spec.ts`: the first review is open beside the list, and a search without a match closes it | The sizes are those of the mockup, compared picture by picture. |
| AC-DLV-023 tablet 820x1180 gutters, two-column lists, full-page slip, no rail (REQ-DLV-023) | `visual/visual.spec.ts`: attention-820, detail-failed-820, tasks-detail-820 | The sizes are those of the mockup, compared picture by picture. |
| AC-DLV-023 exact boundaries 767/768 and 1023/1024 (REQ-DLV-023) | `carried.spec.ts`: list and detail appear and go exactly at 1024<br>`access.spec.ts`: no view runs off the side at ${width}<br>`visual/visual.spec.ts`: attention-768 |  |
| AC-DLV-023 long hashes and titles wrap without clipping; badges not clipped (REQ-DLV-023) | `carried.spec.ts`: long names, file names and stamps are never cut off at ${width} |  |
| AC-DLV-023 selected detail and focus preserved across live SSE refresh on desktop (REQ-DLV-023) | `carried.spec.ts`: an open detail and the focus in it survive what happens elsewhere<br>`smoke.spec.ts`: a live event keeps scroll, focus and an open row |  |
| AC-DLV-023 Specs Ledger Pulse fit at 1280 and 820 without horizontal scroll (REQ-DLV-023) | `smoke.spec.ts`: no sideways scroll, 44px targets and a whole dock at ${width} |  |
| AC-DLV-023 project switch returns to Attention and keeps history isolated on desktop (REQ-DLV-023) | `carried.spec.ts`: another project starts clean: no ticks, no filter, no window<br>`server/journeys.spec.ts`: switch project: only the other project is on the page, and the session stays |  |
| AC-DLV-023 mobile regression 390x844 bottom bar, no rail, single column (REQ-DLV-023) | `visual/visual.spec.ts`: attention-390, tasks-detail-390<br>`smoke.spec.ts`: no sideways scroll, 44px targets and a whole dock at ${width} |  |
| AC-DLV-023 desktop Back on the auto-selected first match hides the slip (REQ-DLV-023) | Retired | On a wide screen the detail is always open beside the list, so there is no Back button that hides it. |
| AC-DLV-023 desktop zero-match filters hide the detail pane; clearing restores first match (REQ-DLV-023) | `carried.spec.ts`: the first review is open beside the list, and a search without a match closes it |  |
| AC-DLV-023 sticky suppression clears on row pick, filter change and project switch (REQ-DLV-023) | `carried.spec.ts`: the first review is open beside the list, and a search without a match closes it<br>`carried.spec.ts`: another project starts clean: no ticks, no filter, no window | Only the opening and closing by filter and project is left. Without a Back button on a wide screen nothing has to remember that a detail was hidden. |
| AC-DLV-023 resize across 1024 re-renders master/detail mode (REQ-DLV-023) | `carried.spec.ts`: list and detail appear and go exactly at 1024 |  |
| AC-DLV-023 resize 700->1100 issues exactly one list and one slip fetch (REQ-DLV-023) | `server/carried.spec.ts`: from a phone to a wide window: the list and the first detail are read at most once each |  |
| AC-DLV-023 desktop SSE refresh emptying queue or filter hides stale slip (REQ-DLV-023) | `carried.spec.ts`: the last review is decided by somebody else: no old detail stays, and a new one opens by itself<br>`carried.spec.ts`: the first review is open beside the list, and a search without a match closes it |  |
| AC-DLV-023 desktop explicit slip whose item disappears hides stale pane (REQ-DLV-023) | `carried.spec.ts`: a review that somebody opened is decided by somebody else: it says so and offers no decision | Changed on purpose: the detail stays and says what was decided, instead of going away. |
| AC-DLV-023 tasks stale silent detail response does not hide newer pane (REQ-DLV-023) | `carried.spec.ts`: a late answer for the task before never takes the place of the open one |  |

## ui/e2e/live-gate.spec.ts (17)

| Old test | Now | Note |
|---|---|---|
| C1 held project GET + late event + held fresh render: writes stay gated until replay and fresh render settle | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile |  |
| C1 reverse order: GET settles first, event arrives during held first render | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile<br>`contract.spec.ts`: a list that was read before the stream started is read again after it |  |
| W4 stale project 401 after switch does not sign out the new session | `server/carried.spec.ts`: a refusal that arrives after its project was left does not sign anybody out |  |
| W4 current-project 401 still signs out and clears private snapshots | `smoke.spec.ts`: a 401 clears the token and asks to sign in, then returns to the same page<br>`carried.spec.ts`: the token is refused: the page signs out and forgets the lists that it had saved |  |
| F2 event during held post-authorization render stales it; corrective render earns Live | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile |  |
| F1 Probe4: pre-event resize render held across the event cannot earn Live | `contract.spec.ts`: ${when}: the late answer comes after the reconnect, and the reopened viewer still gets its text<br>`contract.spec.ts`: ${when}: the viewer is reopened before the late answer, and does not wait for it | An answer counts only when it was asked for after the last change. |
| E1 ledger grants 500 in Phase 2 cannot earn Live; later successful render does | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a list of receipts that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| E2 tasks list 500 in Phase 2 cannot earn Live; later successful render does | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a list of tasks that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| E-specs specs list 500 in Phase 2 cannot earn Live; later successful render does | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a list of specs that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| E-pulse doctor 500 in Phase 2 cannot earn Live; later successful render does | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a system check that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| E3 ledger render aborted by a held user render must not note | `contract.spec.ts`: a message that failed before the drop is opened and closed again: its old error says nothing about the good connection<br>`contract.spec.ts`: a request that fails while the app reconnects does not stop the running try |  |
| W1 exhausted retries: next buffered event schedules a gated refresh to Live without reload | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | There is no number of tries that can run out. Each event and "Try again" read again, without a reload. |
| success paths still earn Live on tasks, specs, ledger and pulse | `access.spec.ts`: no view runs off the side at ${width} | Opens every view and waits until the page says that all is well. |
| F-R4-1 prev-revision 500 in Phase 2 cannot earn Live or mislabel lineage | `carried.spec.ts`: the version before cannot be read: the page says so and calls nothing new<br>`connection.spec.ts`: out of date appears, does not stop a decision, and goes away | Changed on purpose, as above. No rule is called new or changed without the version before. |
| F-R4-2 desktop tasks auto-detail 500 in Phase 2 cannot earn Live | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a task that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| F-R4-2 desktop attention auto-detail 500 in Phase 2 cannot earn Live | `connection.spec.ts`: out of date appears, does not stop a decision, and goes away<br>`smoke.spec.ts`: a failed refresh keeps old data under a message, and Try again clears it | Changed on purpose: a review that cannot be refreshed is marked "out of date" with "Try again", and no longer stops a decision. The server checks every decision itself. |
| F-R4-3 buffered event while Syncing but not authorized does not schedule a refresh | Retired | It tested the inner timing of the old list of waiting events, which does not exist any more. An event only marks what is out of date. What a person sees of it is proven by "back after a drop" above. |

## ui/e2e/mobile.spec.ts (8)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-023 Attention first: five complete rows at 390x844 and widths 360/390/430 (REQ-DLV-023) | `visual/visual.spec.ts`: attention-360, attention-390, attention-412<br>`access.spec.ts`: no view runs off the side at ${width} | How many rows fit is decided by the mockup, compared picture by picture. |
| AC-DLV-023 five destinations navigate and Back returns between destinations (REQ-DLV-023) | `carried.spec.ts`: Back goes through the destinations in the order they were visited |  |
| AC-DLV-023 decision slip opens full-page and Back returns to the filtered list at 360/390/430 (REQ-DLV-023) | `carried.spec.ts`: Back from a task keeps the filter of the list<br>`smoke.spec.ts`: back returns to the same scroll position and focuses the row |  |
| AC-DLV-023 project switcher opens, changes project, and closes at 360/390/430 (REQ-DLV-023) | `smoke.spec.ts`: switching project keeps the session and shows only the new project<br>`server/journeys.spec.ts`: switch project: only the other project is on the page, and the session stays<br>`visual/visual.spec.ts`: switcher-390 | Changed on purpose: another project does not ask for the token again (v1.1 section 5). |
| AC-DLV-023 401 shows signed-out state and token is never persisted (REQ-DLV-023) | `smoke.spec.ts`: sign-in refuses a bad token, keeps a good one across a reload<br>`server/carried.spec.ts`: hostile text in every record stays text, asks no other host for anything, and nothing private is kept | Changed on purpose: the token is kept for the tab (v1.1 section 5). The second test proves that it is not on the disk. |
| AC-DLV-023 signed-in session revoked at runtime shows signed-out and clears the token (REQ-DLV-023) | `smoke.spec.ts`: a 401 clears the token and asks to sign in, then returns to the same page |  |
| AC-DLV-025 exact hashed routes match dist manifest and no remote assets (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms<br>`smoke.spec.ts`: nothing is requested from another host |  |
| AC-DLV-023 no console errors, no cross-origin requests, reduced motion honored (REQ-DLV-023) | `production.spec.ts`: the shipped app starts under the strict policy, asks its own server, and offers only the token form<br>`policy.spec.ts`: nothing in the app breaks the strict policy<br>`smoke.spec.ts`: nothing is requested from another host<br>`access.spec.ts`: with less motion nothing moves on any view or in a window |  |

## ui/e2e/offline.spec.ts (13)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-024 cold offline without a snapshot: shell, exact banner, Retry, writes disabled (REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a cold start without a connection and without a saved list: the page, what is wrong, and one button | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 warm snapshot then cold offline: summaries shown read-only with last-synced banner (REQ-DLV-020, REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a cold start with the network cut shows the saved list, says how old it is, and why nothing can be decided | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 warm disconnect disables writes; reconnect is Syncing until replay + detail refresh | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: writing is off without a connection and while the newest data loads, with the reason, and on again after it | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-024 project switch aborts the old stream, clears its snapshot, shows no cross-project rows (REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: switching project ends the old stream and never mixes two lists | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-024 stream 401 clears IndexedDB snapshots; Cache Storage keeps only the public shell (REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a server that begins to ask for a token: the saved lists are deleted, and only public files stay | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 upgrade retires the old cache only after handover (REQ-DLV-020) | Card `deliver-ui-ui-offline-pwa`<br>`worker.spec.ts`: two open tabs of the old UI go on until they are closed, with what is typed in them; then the new UI comes | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 install fails atomically when a precache asset is missing (REQ-DLV-020) | Card `deliver-ui-ui-offline-pwa`<br>`worker.spec.ts`: one missing file: nothing is kept, and the page works without a worker | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-024 uncertain POST stays pending: reconcile by GET, then explicit same-key retry (REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a decision without an answer: after a look at the server it is sent again with the key of the first time | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-024 no token persisted anywhere; SW never intercepts API, SSE or Authorization requests (REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: the token is kept for the tab and nowhere else, and with a token no list is saved<br>`worker.spec.ts`: the worker never answers for the API, the event stream, a token, a write or itself | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 invalid cursor resets and reopens from the beginning (REQ-DLV-020) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: a position that the server does not know: the page starts again from now and is healthy | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 SSE request precedes the first visible-record read on fresh load and after project switch (REQ-DLV-020) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: nothing counts as new that was read before the stream was open | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 verify and export stay disabled in OfflineNoSnapshot, OfflineSnapshot and Syncing; enabled only at Live (REQ-DLV-020, REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`offline.spec.ts`: the export stays off for as long as the newest data loads | Covered by card deliver-ui-ui-offline-pwa. |
| AC-DLV-020 service worker never intercepts unauthenticated API or SSE GETs, nor any non-GET (REQ-DLV-020, REQ-DLV-024) | Card `deliver-ui-ui-offline-pwa`<br>`worker.spec.ts`: the worker never answers for the API, the event stream, a token, a write or itself | Covered by card deliver-ui-ui-offline-pwa. |

## ui/e2e/serve-helper.mjs (1)

| Old test | Now | Note |
|---|---|---|
| (the whole file) | Retired | Not a test: the helper that served the old build. `ui-next/scripts/serve.mjs` and `ui-next/tests/server/deliver.mjs` do that now. |

## ui/tests/budgets.test.mjs (48)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-025 budget limits and gzip level are pinned (REQ-DLV-025) | Retired<br>Card `deliver-ui-ui-gate-and-ci` | The design has no size ceiling any more (v1.1 section 12). The gate card records the size and stops a growth of more than 15% without a note. |
| AC-DLV-025 html/sw extraction finds links and precache (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms<br>Card `deliver-ui-ui-offline-pwa`<br>`worker.spec.ts`: the build writes the list of files, the network-first part and the name into sw.js | Covered by card deliver-ui-ui-offline-pwa for the list in the worker. |
| AC-DLV-025 pass at exactly the shell gzip limit, no bearer sent (REQ-DLV-025) | Retired<br>Card `deliver-ui-ui-gate-and-ci` | The design has no size ceiling any more (v1.1 section 12). The gate card records the size and stops a growth of more than 15% without a note. |
| AC-DLV-025 fail one byte over the shell gzip limit (REQ-DLV-025) | Retired<br>Card `deliver-ui-ui-gate-and-ci` | The design has no size ceiling any more (v1.1 section 12). The gate card records the size and stops a growth of more than 15% without a note. |
| AC-DLV-025 pass at exactly the inline critical CSS limit (REQ-DLV-025) | `production.spec.ts`: the page has no inline script or style, so the strict policy can be on | There is no inline CSS any more, so there is no limit for it. |
| AC-DLV-025 fail one byte over inline CSS; counted in HTML, not double counted (REQ-DLV-025) | `production.spec.ts`: the page has no inline script or style, so the strict policy can be on | There is no inline CSS any more, so there is no limit for it. |
| AC-DLV-025 pass at exactly the unique precache raw limit (REQ-DLV-025) | Retired<br>Card `deliver-ui-ui-gate-and-ci` | The design has no size ceiling any more (v1.1 section 12). The gate card records the size and stops a growth of more than 15% without a note. |
| AC-DLV-025 fail one byte over the precache raw limit (REQ-DLV-025) | Retired<br>Card `deliver-ui-ui-gate-and-ci` | The design has no size ceiling any more (v1.1 section 12). The gate card records the size and stops a growth of more than 15% without a note. |
| AC-DLV-025 duplicate precache entries are counted once (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | Each file is one row of the manifest, and is on the disk once. |
| AC-DLV-025 identical bodies at two precache routes are each counted (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | Each file is one row of the manifest, also when two have the same content. |
| AC-DLV-025 missing asset (404) fails (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms<br>`production.spec.ts`: the shipped app starts under the strict policy, asks its own server, and offers only the token form | The second one opens the page, which needs every file that it links to. |
| AC-DLV-025 extra linked asset not in the allowlist fails (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms<br>`production.spec.ts`: the shipped app starts under the strict policy, asks its own server, and offers only the token form |  |
| AC-DLV-025 extra precached asset not in the allowlist fails (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms |  |
| AC-DLV-025 allowlist entry never referenced fails (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms |  |
| AC-DLV-025 dist manifest mode maps index.html to / and checks both directions (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms |  |
| AC-DLV-025 fallback mode without a dist manifest cross-checks HTML links against precache (REQ-DLV-025) | Retired | The build always writes a manifest, so there is no second way without one. |
| AC-DLV-025 redirect instead of 200 fails as missing (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 unexpected content type fails (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. The types that the server sends are in crates/deliver-server/tests/assets.rs. |
| AC-DLV-025 gzip level is pinned to 9, not 6 (REQ-DLV-025) | Retired | No limit depends on the level any more. The build packs with level 9 and with brotli, and the size guard of the gate card counts the brotli size. |
| AC-DLV-025 embedded font bytes are counted in shell and precache (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | No font ships: the page uses the fonts of the device. A font would need its row like every other file. |
| AC-DLV-025 non-loopback and non-http BASE_URL refused as usage error (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 gzip-encoded JS is measured decoded at exactly the precache limit (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 gzip-encoded JS one byte over the decoded precache limit fails (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 encoded HTML/SW/manifest parse and measure identically to unencoded (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | Every packed file is unpacked and has to be the same as the plain one. |
| AC-DLV-025 unknown content-encoding is a contract failure (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 decompression bomb fails fast instead of hanging (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 CLI subprocess exit 0 with three budget lines and empty stderr (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CLI subprocess exit 1 on budget failure without printing bodies (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CLI subprocess exit 1 on missing and extra assets (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 trickling response hits the hard per-request deadline (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 overall deadline bounds the whole run (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 off-origin precache and expected entries are never fetched (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |
| AC-DLV-025 prototype fixtures are never fetched nor counted (REQ-DLV-025) | `production.spec.ts`: no practice data, panel, token or word is in the shipped files<br>`production.spec.ts`: the search for practice words finds them in the build that has them | The practice data of now is the simulated server. |
| AC-DLV-025 default manifestPath resolves to the repo ui/dist/manifest.json (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CHECK_BUDGETS_NO_DIST_MANIFEST only exactly '1' enables fallback (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CLI default dist manifest: matching fixture exits 0 (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms |  |
| AC-DLV-025 CLI default dist manifest: extra precached asset not in manifest exits 1, fallback passes (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms |  |
| AC-DLV-025 CLI default dist manifest: missing manifest route exits 1 (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | A build without a manifest cannot be read, so every test about it fails. |
| AC-DLV-025 CLI invalid CHECK_BUDGETS_MANIFEST override fails closed (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 library manifest path pointing nowhere fails, never fallback (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 empty CHECK_BUDGETS_MANIFEST keeps the default cross-check (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CLI manifest override with non-object JSON fails closed (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 library distManifest non-object values fail closed (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 library whitespace manifestPath uses the default manifest (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 CLI manifest override with invalid file rows fails closed (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 library distManifest with invalid file rows fails closed (REQ-DLV-025) | Retired | A setting of the old command, which goes with `ui/`. The new check is an ordinary test without settings. |
| AC-DLV-025 served web manifest with invalid shape fails closed (REQ-DLV-025) | `production.spec.ts`: the manifest lists every file, with the right hash, size and packed forms | Also reads the icons of the web manifest and looks each one up. |
| AC-DLV-025 CLI refuses non-loopback BASE_URL with exit 2 (REQ-DLV-025) | Retired | A defence of the old checker, which downloaded the files from a running server. The new check reads `dist/` from the disk. |

## ui/tests/perf.test.mjs (13)

| Old test | Now | Note |
|---|---|---|
| profile encodes the design section 4 phone profile exactly | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The profile of a slow phone. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| threshold constants match 08 section 3 item 6 / 04 section 5 ceilings | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The limits of the three times. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| percentile75 is nearest-rank, not the mean | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. How the 75th percentile is taken. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| evaluateRuns passes at the ceiling and fails above it, with margins | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. Pass and fail at the limit. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| evaluateRuns fails closed on missing, empty, or invalid values | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. Missing values fail. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| formatSummary prints a PASS/FAIL table with p75 and ceilings | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The table that is printed. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| buildReport shape carries runs, summary, profile and pass flag | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The report file. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| parseArgs handles flags and env, rejects unknown arguments as usage errors | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The arguments of the command. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| CLI fixture mode exits 0 when every p75 is within ceiling | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The end code when all is well. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| CLI fixture mode exits 1 on any threshold miss (nested runs shape) | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The end code when a limit is missed. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| CLI exits 2 on usage errors (unknown arg, non-loopback BASE_URL) | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The end code for a wrong call. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| evaluateRuns requires exactly 20 measured runs per metric | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. Twenty runs for each value. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |
| buildCdpCalls issues the exact design profile (4x CPU, 10 Mbps, 50 ms RTT) | Card `deliver-ui-ui-gate-and-ci` | Not decided yet. The calls that slow the browser down. It tests the tool `ui/scripts/perf.mjs`, not the UI. The design (section 13) says that the gate keeps the speed measurements, but the gate card does not name them, and the tool goes with `ui/` at the cut-over. |

## ui/tests/reducer.test.ts (16)

| Old test | Now | Note |
|---|---|---|
| AC-DLV-020 initial state is offline, read-only, no snapshot (REQ-DLV-020) | `connection.spec.ts`: a slow start shows "Updating", but is not announced as if something had been wrong<br>`carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile |  |
| AC-DLV-020 events buffer during initial reads, then replay in order (REQ-DLV-020) | `contract.spec.ts`: the first start asks for now; a reconnect names the last event<br>`server/client.spec.ts`: stream: from a known position only what came after it | Events are not kept back any more; the server sends again what came after the last known one. |
| AC-DLV-020 duplicate events are dropped, buffered and live (REQ-DLV-020) | `carried.spec.ts`: an event that comes twice is used once |  |
| AC-DLV-020 writes stay disabled until authorization + replay + detail refresh (REQ-DLV-020) | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile<br>`connection.spec.ts`: every action that the connection switches off has its reason in the same bar |  |
| AC-DLV-020 flags alone never open the writes gate without a Live stream (REQ-DLV-020) | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile |  |
| AC-DLV-020 backoff is deterministic, starts at 1s and caps at 30s (REQ-DLV-020) | `carried.spec.ts`: new tries come after 1, 2, 4, 8, 15 and then every 30 seconds | The steps are 1, 2, 4, 8, 15 and 30 seconds, as in the mockup. The fifth was 16. |
| AC-DLV-020 LiveSync reconnects through the injected timer with bounded delays (REQ-DLV-020) | `carried.spec.ts`: new tries come after 1, 2, 4, 8, 15 and then every 30 seconds<br>`smoke.spec.ts`: offline keeps the data, blocks writes, and reconnects |  |
| AC-DLV-020 invalid cursor resets the cursor and reopens from the beginning (REQ-DLV-020) | `contract.spec.ts`: a position that the server does not know is forgotten at once<br>`server/client.spec.ts`: stream: a position that the server does not know is refused as such |  |
| AC-DLV-024 unauthorized clears cursor, seen ids, snapshot flag and pending write (REQ-DLV-024) | `carried.spec.ts`: the token is refused: the page signs out and forgets the lists that it had saved<br>`smoke.spec.ts`: a 401 clears the token and asks to sign in, then returns to the same page |  |
| AC-DLV-024 a late event from the old generation cannot mutate the new project (REQ-DLV-024) | `server/journeys.spec.ts`: switch project: only the other project is on the page, and the session stays<br>`server/carried.spec.ts`: a refusal that arrives after its project was left does not sign anybody out |  |
| AC-DLV-024 uncertain POST stays pending; explicit same-key retry only after reconcile, within TTL (REQ-DLV-024) | `smoke.spec.ts`: a lost request leaves a pending banner; sending again applies it once<br>`smoke.spec.ts`: a lost reply is recognised as saved<br>`server/journeys.spec.ts`: a lost request: "Check again" says that nothing was saved, and sending again uses the same key |  |
| AC-DLV-024 pending retry is refused after the 24h idempotency TTL (REQ-DLV-024) | `contract.spec.ts`: no answer, and somebody else decided something different: it is not called confirmed | There is no limit of 24 hours any more: a decision without an answer lives only as long as its tab. After that time the server may have forgotten the key, but the page reads the review first and a review that is closed cannot be decided again. |
| AC-DLV-024 writeRetry is refused unless the sync state can write (REQ-DLV-024) | `carried.spec.ts`: a decision without an answer waits too: "Send again" is off until the page is up to date, and then works once<br>`server/carried.spec.ts`: a decision without an answer: not sent again while offline, then once, with the same key |  |
| AC-DLV-024 offline banners use the exact design strings (REQ-DLV-024) | `connection.spec.ts`: offline appears, can be closed, is explained, and goes away<br>`newcomer.spec.ts`: without a token, the list is saved on the device and shown when offline | The new words are in the design and in the pictures. |
| AC-DLV-024 snapshots are unauthenticated-loopback only (REQ-DLV-024) | `newcomer.spec.ts`: without a token, the list is saved on the device and shown when offline<br>`server/carried.spec.ts`: hostile text in every record stays text, asks no other host for anything, and nothing private is kept |  |
| AC-DLV-024 snapshot summaries strip tokens, evidence, excerpts and bodies (REQ-DLV-024) | `carried.spec.ts`: the token is refused: the page signs out and forgets the lists that it had saved | Reads the saved list: number, title and state, nothing else. |

## ui/tests/review.test.ts (12)

| Old test | Now | Note |
|---|---|---|
| canSendWrite: only Live with a settled pending slot may write (REQ-DLV-024) | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile<br>`connection.spec.ts`: every action that the connection switches off has its reason in the same bar |  |
| newIdempotencyKey: fresh key per intent, never empty (REQ-DLV-012) | `server/carried.spec.ts`: approving sends exactly the decision, once, with a key of its own<br>`server/journeys.spec.ts`: a lost request: "Check again" says that nothing was saved, and sending again uses the same key |  |
| approveEligibility: complete fresh nonfailed machine evidence approves (REQ-DLV-012) | `unit/domain.spec.ts`: complete results: approving is open, and there is nothing to override |  |
| approveEligibility: FAIL, missing, drift, ambiguity and no hash each block APPROVE (REQ-DLV-012) | `unit/domain.spec.ts`: a failed, missing or old result and an open question close approving, each with its reason, and open the override<br>`unit/domain.spec.ts`: no file, or another file than the one shown: neither approving nor the override<br>`unit/domain.spec.ts`: an older version of the spec: only update or stop, whatever else is open |  |
| overrideEligibility: nonblank comment + bound hash + no drift required (REQ-DLV-013) | `unit/domain.spec.ts`: no file, or another file than the one shown: neither approving nor the override<br>`unit/domain.spec.ts`: an older version of the spec: only update or stop, whatever else is open<br>`smoke.spec.ts`: an override is never preselected and needs a comment |  |
| repinSelectionValid: replacement ac_keys must be nonempty (REQ-DLV-006) | `carried.spec.ts`: updating to the latest spec needs at least one check |  |
| retainedBlockedSelection: dispatched leave, blocked stay selected (REQ-DLV-023) | `smoke.spec.ts`: dispatch reports started and waiting tasks apart, and keeps the waiting one selected |  |
| fetchAllPages: later cursor pages are collected for local filtering (REQ-DLV-023) | `server/client.spec.ts`: all pages are read, and none twice<br>`carried.spec.ts`: the search looks through the whole list, also what the server sent on later pages |  |
| isRelevantToDialog: same-entity events stale a dialog, unrelated do not (REQ-DLV-024) | `carried.spec.ts`: a window about a spec closes when that spec changes, and stays when something else does<br>`smoke.spec.ts`: a confirmation closes when the item changes underneath it |  |
| isRelevantToDialog: related keys stale a dialog, unrelated keys do not (REQ-DLV-006) | `carried.spec.ts`: a window about a spec closes when that spec changes, and stays when something else does |  |
| gateAllowsNote: only a post-authorization render with no arrivals since its own start may satisfy replay/detail | `carried.spec.ts`: back after a drop: nothing can be decided until what is on the page was read again, also when something happens meanwhile<br>`contract.spec.ts`: a list that was read before the stream started is read again after it |  |
| refreshErrorAction: stale or aborted refresh errors are ignored; only a current 401 signs out (F3) | `server/carried.spec.ts`: a refusal that arrives after its project was left does not sign anybody out<br>`contract.spec.ts`: a request that fails while the app reconnects does not stop the running try |  |

## ui/tests/walkthrough.md (1)

| Old test | Now | Note |
|---|---|---|
| (the whole file) | Card `deliver-ui-ui-human-verification` | A list for a person with a screen reader (AC-DLV-026). Nobody has done it yet. No automatic test takes its place. |
