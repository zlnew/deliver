# AC-DLV-026 human accessibility walkthrough (TASK-034)

This is a checklist **for a human reviewer**. It has not been performed
by completing this document, and no sign-off below implies that any
person has done so. The automated companion is
`ui/e2e/accessibility.spec.ts` (axe plus explicit composited contrast,
target size, keyboard, zoom, reduced-motion and live-region checks);
this walkthrough records the human keyboard/screen-reader judgment
that automation cannot make (REQ-DLV-026 / AC-DLV-026, HUMAN). The
`perf/a11y walkthrough` proof in `ci/trace.json` stays `planned` until
a person completes and signs this sheet against an exact build.

## Setup (fill in before starting)

- Build / commit under review: ______________________________
- Browser and version: ______________________________
- Screen reader and version (or "none — keyboard only"): ______________________________
- Operating-system zoom / display scaling: ______________________________
- Server: a running `deliver serve` with one seeded project that has
  at least one open attention item able to be approved, one item able
  to be overridden, and tasks in READY state. Record how it was seeded
  (no credentials, tokens, or host paths in this file):
  ______________________________
- Date started: ______________________________

## Checklist

Mark each row Pass / Fail and note anything unexpected. Expected
results are given so a failure is attributable, not discretionary.

| # | Step | Expected result | Result | Notes |
|---|---|---|---|---|
| 1 | Using only the keyboard, Tab/Shift+Tab through all five views (Attention, Specs, Tasks, Ledger, Pulse) via the primary navigation. | Every destination is reachable, focus is always visible, and the current view is announced (it is the `aria-current` destination). | | |
| 2 | Screen reader: move through the Attention list. | Headings, list size, and each row's title, reason in words, keys and status ("Needs review" etc.) are read; nothing is conveyed by colour alone. | | |
| 3 | Keyboard only: open an approvable attention item's decision slip (Enter on its row). | The slip appears; Back and the decision controls are reachable by Tab; focus order is logical. | | |
| 4 | Choose the approve action with Enter. | A confirmation dialog appears naming the attention key, task key, spec pin and artifact hash; initial focus is inside the dialog (Cancel). | | |
| 5 | Press Tab repeatedly, then Shift+Tab repeatedly, inside the dialog. | Focus cycles only within the dialog (focus trap); it never lands on the page behind. | | |
| 6 | Screen reader: read the dialog. | Title, summary lines and buttons are announced as a modal dialog; an override dialog (if tested) reads every sealed reason code and detail in words. | | |
| 7 | Cancel three ways, reopening between each: activate Cancel, press Escape, and (if present) activate any close control. | Each closes the dialog, sends no write, and returns focus to the control that opened it (focus restore). | | |
| 8 | Reopen and confirm the decision entirely by keyboard (Tab to Confirm, Enter). | Exactly one write is sent after server success; the item leaves the open queue; focus lands somewhere sensible (not lost to the page top without announcement). | | |
| 9 | Dismissal by change: with a confirmation dialog open, have the record change (a second client/session updates the same item). | The stale dialog is dismissed, a status message says the record changed and latest state was reloaded, and no write is sent from the stale dialog. | | |
| 10 | No shortcut approval: with a decision slip focused (not in a text field), press single keys `a`, `y`, `Enter` variants without activating a button, plus Ctrl+Enter and Alt+a. | No dialog opens, nothing is approved/dispatched/overridden, and no write is recorded. (View-switching Alt+1…5, if used, changes view only.) | | |
| 11 | Keyboard-only on the other views: open a spec reference excerpt dialog (Specs), select READY tasks and use the dispatch confirmation (Tasks), open Ledger/Pulse content. | Each control and dialog is operable by keyboard; dialogs trap and restore focus as in steps 5–7; the reference dialog closes with Escape and returns focus to its invoker. | | |
| 12 | Async updates: while on a list view, cause a server-side change (second client). | The polite live region announces the sync/result once; not every event is announced; the changed row is updated without focus being lost if it held focus. | | |
| 13 | 200% zoom: set browser zoom to 200% (or OS equivalent), reopen a confirmation dialog at that zoom. | Layout reflows to one column with no horizontal scrolling; dialog content scrolls vertically inside the dialog; Cancel is reachable (scroll if needed) and cancels with no write; decision actions on the slip remain reachable. | | |
| 14 | Reduced motion: enable the OS/browser "reduce motion" setting, reload. | The decision slip and dialogs appear without sliding/fading animation or transitions; nothing essential is lost. | | |
| 15 | Targets and contrast spot-check (touch laptop/phone viewport): inspect navigation, row actions, dialog buttons, checkboxes. | Every control is at least 44×44 CSS px (labels count for wrapped checkboxes); text is comfortably readable at arm's length; focus outline is clearly visible against its background in every state, including a disabled/in-flight button. | | |
| 16 | Colour independence: with the queue showing pass/fail/borderline and status colours, read rows with the screen reader or by covering colour cues. | Every state is also a word ("Needs review", reason text, gate labels, mode words such as AUTO/override); the gate strip has a text label; selected navigation has `aria-current`, not only a coloured tick. | | |

## Result and sign-off (blank until a human performs it)

- Overall result: Pass / Fail (delete as completed by the reviewer)
- Defects found (behavior, view, steps above): ______________________________
- Reviewer name (human): ______________________________
- Date completed: ______________________________
- Build/commit reviewed: ______________________________
- Signature: ______________________________

Automated results on the same build, for reference only (they do not
replace this walkthrough): `node ui/scripts/perf.mjs` summary table
and `npx playwright test e2e/accessibility.spec.ts` in `ui/`.
