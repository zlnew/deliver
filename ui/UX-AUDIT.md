# UX audit: what would a newcomer ask?

Rounds 3 and 4. Everything new in round 4 is in "Added in round 4". Rows that round 4 changed say so.

Date: 2026-12-24. Rule: nobody may be left asking "what is this text, what is this code, what does this mean".

## How it was done

1. A script opened each of the 99 screens and states from `scripts/shoot.mjs`, at 390 and 1440 wide, opened every section on it, and wrote down every visible text, placeholder, choice and button name.
2. The list is `text-inventory.txt` in the artifact folder. Numbers, dates and codes that differ only in value were counted once. That left **932 different texts**.
3. I read all of them and asked: would somebody who never saw Deliver know what this is? If not, I reworded it, gave it a label, or explained it on the spot.
4. The same script ran on the round 2 version, to count what changed.

| Count | Texts |
|---|---:|
| In round 2 | 937 |
| Removed or reworded | 351 |
| New or reworded | 346 |
| Unchanged, read and kept | 586 |
| **In round 3, all read** | **932** |
| Still raise a question | 7 kinds, listed at the end |

The tables group texts that raise the same question. "i" means the small round button that explains one word on the spot, by click, touch or keyboard. "Changed" means the answer is new in this round.

A test walks more than 80 screens and states and fails on a word that names an audience or department, a code without a label, raw braces, or an icon button without a name and a tooltip. It cannot judge whether a sentence is clear. That part is my reading only.

## On every screen

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| Name with arrow ("Payments") | What is this? | Opens "Switch project". Tooltip and spoken name say so | yes, the short address name is gone |
| "Demo" tag, on phones too since round 4 | Is this real? | The tour, Help and Connection say that all of it is made up | no |
| Coloured dot and "Live" | Why is it there? | **Removed in round 4.** While all is well, nothing is said | yes |
| Number in the menu, wide screen | 8 of what? | Words: "8 waiting", "1 draft", "2 ready", "3 receipts" | yes |
| Number in the menu, phone | 8 of what? | Explained in tour step 4 and in Help under "Numbers in the menu". Spoken name has the words | yes |
| `TASK-002`, `SPEC-001`, `REQ-008`, `AC-013`, `ATT-010`, `GRT-003`, `REF-001`, `WH-001` | What is this code? | The name comes first. The code follows, small, with its kind: "Task number TASK-002". An "i" says once what numbers are for | yes |
| "version 2" | Version of what? | Always next to the name of the spec or document. Never "r2" | no |
| `d29112 … 8d229e` | What are these letters? | Labelled "Fingerprint of the file", with an "i", a line that says what it decides (round 4: "Approving this review approves exactly this version"), and Copy for the whole code | yes |
| Date and time | Which time zone, how long ago? | Always the date and time of your own device, or "today at 14:03". No "3h" | yes |
| Icon-only buttons (Help, Close, "i") | What does it do? | Each has a spoken name and a tooltip | yes, tooltips |
| "Copy" | Did it work? | Changes to "Copied", or "Not copied" if the browser refuses | yes |
| Small message at the top | Why did this appear? | Says what changed in a full sentence, with a close button | no |

## Sign-in and session

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Access token" | What is that, where do I get one? | "i": a private code, like a password, from the person who invited you | yes |
| "Open the demo" | Can I break something? | "Nothing is real, so you cannot break anything" | no |
| "Kept for this tab only" | Am I still signed in tomorrow? | "Closing the tab signs you out" | no |
| Spec, Task, Checks, Your decision, Receipt | What are these steps? | One sentence under each | no |
| Spoken state "Signed out" | Screen readers heard "Locked" | Says "Signed out" now | yes |
| Token refused | What now? | "Check that you copied all of it, or ask for a new one" | no |
| "Sign in again" | Did I do something wrong? | "Your session ended" | no |

## Tour and Help

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Step 1 of 4" | How long is this? | Four steps, "Skip the tour" on the first | no |
| Example rows in step 2 | Are these real? | They are the same items the list shows afterwards | yes, new sample names |
| Word list | What is "attestation" elsewhere? | "Also called: attestation". It says only that the other name exists | yes |
| "Check bars", "Number", "Signing key" | Not in the list before | Three new words | yes |
| "Numbers in the menu" | What do they count? | One line per section | yes |
| Shortcut keys | What are these letters? | Folded away under "Keyboard shortcuts", action first, key second | no |
| "No word matches" | Is it broken? | "Try a shorter one" | no |

## Project switcher and Connection

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| Project row | Which one do I need? | Name, one line about it, and "8 to review" or "Nothing waiting" | yes, address name removed |
| "Last update" | Of what? | Under the sentence about the connection | no |
| "Everything works", "Updating", "Reconnecting", "Offline", "Out of date" | Can I still work? | Round 4: one sentence for each that says what you can do | yes |
| "Sign out" | What happens? | Says that you are signed in for this tab only | no |

## Review: list

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| Section name | Review what? | "Work that stopped because it needs a person. Pick one to see why." | no |
| Four small coloured bars | What do the colours mean? | Colour key above the list, "i" with the order, and words in the row: "2 of 3 checks passed" | yes |
| "2 of 3" when there are four bars | Why not four? | Grey is "Not needed" in the colour key. Only needed checks are counted | yes |
| "No results yet" | Is that bad? | Yellow bars, "Waiting" in the colour key | yes |
| Label "Check failed", "Spec changed", "High risk", "Borderline score", "Check out of date" | What does it want from me? | The opened item says why, and the usual next step | no |
| "+1 more" | More what? | "Question for you +1 more" is a second reason. The item shows it as "Another reason" | yes |
| Dashed frame on "Spec changed" | Why dashed? | The words carry the meaning. The frame only repeats it | no |
| "filtered" on Search | What does it mean? | The list is not complete because a filter is set. It said "on" before | yes |
| Empty list | Is something broken? | "Nothing is waiting for you", and that new items appear by themselves | no |
| No match | Where did my items go? | "Nothing matches your search", with a button that shows everything | no |
| Load failed | Did I lose something? | "The server had a problem. Nothing was changed." and "Try again". The number 500 is gone | yes |
| Offline, or an old list | Is this still true? | Round 4: "Offline: you can read what is saved, but you cannot decide until you are back. This is how it was today at 14:03." | yes |

## Review: decided items

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "4 decided" | Decided by whom? | Each item has "Decided by: You, in this app" | yes |
| Label "Approved", "Rejected", "Stopped" | Did it happen or do I still have to do it? | Past tense | yes |
| Stored reason and choice | What was in the code block? | Rows: task, why it stopped, decision, comment, decided by, time | yes |
| "Sign-off: Given" | Given by whom? | "Decided by" in the same block | no |

## Review: one item, and a task

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Why this needs you" | Why me? | Plain reason, detail, and "Usual next step" | no |
| Rules, Test, Score, Sign-off | Who checks what? | Word and result under each bar, and an "i" | no |
| "Passed, score 0.96 of 1" | Is that good? | The label says "Passed". "What was asked" has the limit | yes |
| "Borderline, score 0.87 of 1" | Did it pass? | "It is not clearly good or bad", and what it needs to pass | yes |
| "Stored at" `billing://artifacts/…` | Can I open this? | Round 4: "An address inside your project's own file storage. It is not a web page, so a browser cannot open it." Only a web address has "Open" | yes |
| "Earlier results" | Which one counts? | "They do not count any more", with the cause on each | no |
| "What was asked" | Asked by whom? | Spec, risk, when it can start, and the checks in sentences | no |
| "Risk: Low" | Risk of what? | "i" | no |
| "Technical details" with raw text | What is all this? | Removed. Every value in it was already on the page in words | yes |
| "Approved anyway" on a finished task | Is that bad? | "A person finished this task although these points were open", and an "i" | yes |
| "Stop this task" next to the main button | Can I undo it? | A dialog says no before anything is saved | no |
| Unknown task, item or reference | Did I break the link? | "Task number TASK-999 was not found. Nothing was changed.", and a way back. The reference had no label before | yes |

## Decision dialogs

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Needs review → Draft" | What are these two labels? | Under the heading "What happens", with a sentence | no |
| Grey choice | Why can I not press it? | "Not possible now. A check failed." | no |
| "Approve anyway" | What is the difference? | Says what stays on the receipt, and an "i" | no |
| File and fingerprint | Which file do I approve? | Two labelled rows, short fingerprint, "i" | yes |
| "“Refund rules”: from version 1 to version 2" | What changes? | Name of the spec, "i", and the list of checks | yes |
| Ticked boxes in the update | Who ticked them? | "The ones it had before are already ticked" | no |
| "Someone changed this first" | What happened to my decision? | "Nothing was changed. Load it again and review." | no |
| "We don't know yet if your decision was saved" | Do I send it twice? | "Sending it again is safe: it counts only once" | no |
| Empty comment | Why does it stop me? | The message says what to write and why | no |

## Specs and references

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Specs" | What is a spec? | "The rules that finished work must follow", and an "i" | no |
| "This is a draft" | Does it count? | "Agents do not follow it until you approve it" | no |
| "Same as before", "Changed", "Removed in this draft" | Compared with what? | Heading: "Requirements, compared with version 2" | no |
| "Check number AC-013" | Why AC? | Labelled "Check number". The letters are explained in the "i" about numbers | yes |
| "Passes with a score above 0.90 out of 1" | What about 0.87? | "A person decides about 0.85 to 0.90" | no |
| "Based on" | What are these buttons? | "i", and they open the document | no |
| Approve a version | What happens to running work? | Names the tasks that will pause, before you confirm | no |
| One reference: address, fingerprint | What was in the code line? | Rows: document, version, added, address, fingerprint | yes |
| "Refunds · Policy 4.2" | Whose policy? | "Source documents that the specs are based on, for example a company policy" | no |

## Tasks

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| Boxes on some rows only | Why not on all? | "Tick the ones that are ready to start them" | no |
| Started, In progress, Handed in, Being checked | What is the order? | Same order in the filter. "How work moves" in Help shows the way | no |
| "Still waiting · 1" after a start | Did it fail? | "Why: waiting for “Retire paper vouchers” (task number TASK-009)" | yes, the name was missing |
| "They stay ticked" | What do I do now? | "so you can start them later" | no |
| Empty list | What do I do first? | "Start by reading and approving a spec", with a link | no |

## Records

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "Receipts" | For a payment? | "Proof of what was finished, who approved it, and which systems were told", and an "i" | no |
| "Approved automatically" | By whom? | Row: "Nobody had to: all checks passed" | yes |
| File name on a receipt | It was cut off | It has its own line now | yes |
| "Check results it relies on" | What are ATT numbers? | "Result number ATT-022", and an "i" | yes |
| "Place in the receipt chain" | What chain? | "i": like numbered pages in a bound book | yes |
| "Verify receipts" | What does it do? | "Verify tests that no receipt was changed or removed" | no |
| Broken chain | How bad is it? | Names the receipt, what not to rely on, and whom to tell | yes |
| History entry | What was in the code block? | Rows: what happened, about, done by, time | yes |
| "planner, an agent", "Deliver, by itself", "You, in this app" | Who did this? | A name and what it is | yes |
| "Notifications" | On my phone? | "Deliver can tell your other systems when something happens" | no |
| Waiting, Sending, Delivered, Failed | Counting what? | Under "Messages to hooks.example.org" | no |
| "Signing key: Set" | Do I need it? | "Every message is marked with it", and an "i". The key is never shown | yes |
| Message row | What is `grant.issued`? | "Receipt issued: Sign off refund letters", a label, and how often it was tried | yes |
| "Send failed again", "Send waiting now" | Which ones? | The counts are above | no |

## Overview

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| Four big numbers | Of what? | A label above each. Each opens its list | no |
| "System: 1 problem" | What is wrong? | Opens three rows, each with a sentence and where to go | yes |
| "Approved anyway 1" | Is that a problem? | "i" next to "Finished work", and the receipt | no |
| "1 failed · 2 waiting · 1 sending" | What failed? | Heading "Messages to other systems", link "See messages" | no |
| "Export report" | What do I get? | What is inside, the file name, and which programs open it | yes |

## Exact text

It is never shown by itself. Somebody has to press "Show exact message", "Show exact record" or "Show exact text".

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| The whole block | What is this? | A line above it: "The exact message sent to the receiver" | yes |
| Colours | Do they mean something? | No. They only separate names from values, and nothing depends on them | yes |
| Numbers at the left | Part of the text? | Quiet line numbers. They are not copied | yes |
| Line cut at the edge | Is something missing? | "Some lines are longer than this box. Scroll sideways to read them." | yes |
| "Show all 16 lines" | How long is it? | The number is on the button | yes |

## Start problems

| Element | A newcomer might ask | How the screen answers | Changed |
|---|---|---|---|
| "No projects yet" with a command | What do I do with this? | "The first project is made with a typed command, on the computer where Deliver runs", and Copy | yes |
| "Could not load your projects" | Is it me? | "The server had a problem", wait, then whom to tell | yes |
| "Project not found" | What did I do? | "It may have been renamed, or the link has a typing mistake", and a button to choose one | no |

## Added in round 4

| Text | Question | Answer on the screen |
|---|---|---|
| "Updating…", "Reconnecting…", "Offline", "Out of date" in the top bar | What does that mean for me? | A press opens a sentence about it. With very large text it is a sign with the same name |
| "Reconnecting… The connection dropped." | Did I lose something? | "You can read, and decide again when it is back" |
| "This page may be out of date." | Can I trust it? | "You can still decide", the time of the last update, and what happens if somebody was faster |
| A pale button | Why can I not press this? | The reason next to it: "You are offline. This works when you are back." |
| "Connection and sign-out" in Help | Where do I sign out? | The button says it |
| "The submitted file" | Which file? | Name, size, kind, and when it was handed in |
| "What the agent says it did" | Who says this? | The title says it: the agent, not Deliver |
| "Changed since the check of …" | Does the old approval count? | "3 earlier results stopped counting", and a link to them |
| "Fingerprint matches the file shown" | Is this the real file? | The sentence itself, with an "i" at the word fingerprint above it |
| "Fingerprint does not match the file shown" | What do I do now? | What happened, "Do not approve it", and what to do instead |
| "You cannot approve this." | Why? | "The file shown is not the one that was handed in." The same reason is under each approve choice |
| "Showing the first 200 lines of 4,120" | Is the rest checked? | "The whole file was compared, not only the part below" |
| "This file is a PDF and cannot be previewed here" | Is it checked then? | "Deliver has its fingerprint, but not its content, so it cannot compare the two", and in a review what to do before you decide |

## Added in the new build

| Text | Question | Answer on the screen |
|---|---|---|
| "The file changed after you decided." | What happens to my decision? | "That was about the file before it. So your decision cannot be sent again", and what to do: "Look at the new file, then decide again" |
| "Your decision cannot be sent again." | Why, and what now? | "Somebody or something changed the stored copy. Do not approve it. Ask for changes, so the agent hands it in again" |
| "Your comment is kept for you." | Do I have to write it again? | The sentence itself. The comment is there when the review opens again |
| "Somebody decided this before you." | What happened to my decision? | Which decision is saved, that yours was not used, and the comment you wrote |
| No "Download the report" button | Where did it go? | "Could not refresh the report" with "Try again", or the reason next to its place: "Reconnecting. This works again right after." |
| "The file changed while you were deciding." | Is my decision lost? | "This decision cannot be saved. Look at the new file, then decide again", and that the comment is kept |
| "Their comment" and "Your comment was" | Who wrote this? | The words themselves |
| "Review it again" | Where does this go? | To the same review, with its heading in focus |
| "The review could not be read again, so nothing can be sent now." | Why is "Send again" pale? | The sentence itself, and "Try “Check again”" |
| "Could not load the message", "the record", "the text" | Where did the exact text go? | Why it cannot be read, that nothing was changed, and "Try again" |
| "A new version of Deliver is ready." | Do I have to do something? | "You can go on as before", and an "i" that says what a new version is |
| "Finish what you are writing first" | What happens to my text? | "It is lost when the new version loads". With very large text only the first part is shown, so that the page stays in sight |
| "Load the new version", then "Loading…" | Is something happening? | The button says it, and the page starts again |
| No message about a new version while a change has no answer, or while the page is not up to date | none: nothing is missing to a person | The message comes when that is over |
| "You can read it, but you cannot decide until you are back." on the saved list | Where are the buttons? | The sentence itself |
| "The list saved most recently is for the project “billing”." | Which project is this, and why this one? | The sentence itself, with its name in the address. The full name is not saved on the device |
| "The server does not answer yet", with the saved list | Is it broken? Can I work? | "You can read it, but you cannot decide until the server answers." The page goes on by itself |

## Added for text that looks different

| Text | Question | Answer on the screen |
|---|---|---|
| "hidden" in a small frame, inside a text | Is this word a part of the file? | The line above the text: "This part has 1 hidden character, in line 5". The title and the spoken name: "Hidden character" |
| "direction" in a small frame | What direction? | "Hidden character that changes the reading direction", and an "i" |
| "hidden ×40" | Forty of what? | "40 hidden characters" |
| One letter in a dashed frame | What is wrong with this letter? | "The letter “а” is from another alphabet: Cyrillic", and an "i" |
| "Hidden character" | Is it dangerous? | "i": some are harmless, some change the reading direction |
| "Letter from another alphabet" | Why does it matter? | "i": it looks the same, but a program sees another letter. And: a word written in one alphabet has no mark |
| "Only the first 12 of 400 lines are shown." beside the decision | How do I see the rest? | "See all lines" next to it. From the decision window it leads back to the file, and the comment is kept |
| "The first 200 lines have 1 hidden character …" | And the other lines? | The line above it says that they are not shown. After "See all lines" it says "This file has …" |
| "Show all 4,120 lines" under the text | What does it do? | The number is on the button |
| "1 hidden character that changes the reading direction, in line 2. It also has …" | Which one matters most? | It stands first and with its line. The others come after it |
| "Lines 501 to 1,000 of 4,120" under the text | Where am I, and is there more? | The words say both, and the buttons beside them lead on |
| "Show the next 500 lines", "Show the previous 500 lines" | How far does it go? | The number is on the button. At the end it is off |
| "Go to line" | What can I write? | A line number. For a wrong one: "Write a number from 1 to 4,120." After it: "You are at line 733." |
| "Line 1 of 1, part 2 of 14" | Part of what? | Of one very long line |
| "Only lines 501 to 1,000 of 4,120 are shown." beside the decision | How do I see the rest? | "See the other lines" next to it leads to the file |
| "The file changed while it was loading." in place of the fingerprint line, and beside the decision | What do I do now? | "Load it again" next to it. Until that worked, nothing can be decided |
| "The file as it was before it changed" above the text | Is this the file of now? | No, and the line above it says how to get that one |
| "Could not load the whole file" | What do I see now? | The part stays, the line beside the decision still says how much it is, and "Try again" |

## Questions I could not remove

1. **"Why can I not see this Excel table or PDF?"** Round 4 shows text files, and says in one sentence why others cannot be shown. The person still has to open such a file where it is stored.
2. **Names inside the exact text**, such as `grant_key` or `HUMAN_OVERRIDE`. They are what Deliver sends and stores, so changing them would make the text untrue. The same facts are in words above the button.
3. **"Also called: attestation, hash chain, repin…"** The words are strange. They stay in the list because the exact text uses them, so somebody can look them up.
4. **Menu numbers on a phone** have no word next to them. There is no room at 360 px. The tour and Help explain them.
5. **The letters in `AC-`, `ATT-`, `ATN-`, `GRT-`, `WH-`.** Each number has a label, but the letters themselves are explained only in the "i" about numbers and in Help.
6. **Words of the sample company**, such as "card network" and "voucher". A real project brings its own words, and Deliver cannot explain those.
7. **"Spec".** It is explained on the page, in the tour and in Help, but it is still a word that people have to learn. The name was not up for change in this round.
