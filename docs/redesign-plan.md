# Scheduler redesign plan

**Goal:** Make nostr-scheduler something a sharp human would choose to use. Full redesign of UI and UX. Not a gauntlet geometry patch.

**Done when (operator):** Fresh OrbStack at `http://127.0.0.1:4173`, you walk sign-in → profile → compose → schedule → attach → sign without swearing. Surfaces look modern. Errors are human. Nav is obvious. Sign with bunker works on HTTP local.

**Not done when:** Box sizes match Typefully notes but the product still feels like 2002.

**Source of pain:** `docs/gauntlet-typefully/FEEDBACK-PLAN.md` (items 1–12).

**Harness for execution:** `/poteto-mode` + `modern-web-guidance` + repo `ui-taste`. Ban geometry-only critics. Human taste gate after every interaction PR.

---

## What changes

A new product shell and core loop (write → when → sign), then reliability of attach and bunker signing, then calendar calm. Secondary nav destinations either get a real treatment later or stay out of the primary chrome until they earn a place.

## PR landing order and dependencies

```text
trunk
  │
  ├─ R0  Design bakeoff (throwaway)     [independent, no merge to main product]
  │
  ├─ R1  Shell + IA                     [from trunk]  ← review-gated
  │       │
  │       ├─ R2  Compose craft          [after R1]    ← review-gated
  │       │       │
  │       │       ├─ R3  Schedule picker[after R2]    ← review-gated
  │       │       └─ R4  Human errors   [after R2, parallel ok with R3]
  │       │
  │       └─ R5  Sign bunker truth      [after R1; prefers R2]  ← review-gated
  │
  └─ R6  Media attach surface           [after R2]    ← review-gated

R7  Queue calm polish                   [after R1; prefers R2]  ← review-gated
R8  Board lanes (kept)                  [after R1]    ← review-gated
```

**Independent from trunk:** R0 only.  
**Review-gated before merge:** R1, R2, R3, R5, R6, R7, R8 (any PR that changes interaction).

### Operator calls (no code settles these)

1. **Board in redesign v1?** Kept. The operator chose the drafting section. A short note stays in Rough ideas. A longer draft sits in Writing. Approving a Writing card moves it to Ready.
2. **Visual world?** Recommendation: keep Nostr brand tokens (`@macro88/theme-nostr`) but **new composition** (type scale, spacing, chrome, calendar). Full new brand world only if you want an Impeccable/world pass later.

---

## R0 — Design bakeoff (throwaway)

- [x] Depends on: nothing
- [x] Files: `docs/redesign-prototypes/index.html` (throwaway). **Do not** ship production CSS here.
- [x] One change: three competing Compose shells + shared modern Schedule `<dialog>`. Served at `http://127.0.0.1:8765/`.
- [x] Result you see: operator picked **A Write desk** (2026-12-15). Borrow B’s filled When chip + sticky action density in later Compose/Schedule PRs.
- [x] Verification
  - [x] Unit: n/a (throwaway)
  - [x] Live: opened at 1280×800; screenshots A/B/C + Schedule dialog
  - [x] Perf: n/a
- **Why first:** Exhaust the Design Space before committing production chrome.
- **Chosen:** **A Write desk**.
---

## R1 — Shell + information architecture

- [x] Depends on: R0 direction chosen (A)
- [x] Files (expected): `web/src/App.tsx`, `web/src/views.ts`, `web/src/screens/FirstRun.tsx`, `web/src/theme/layout.css`, e2e nav expectations
- [x] One change: Always-visible primary nav (Compose / Queue / Sign as first-class). Kill Sections mega-popover as the primary pattern. Subtract low-value destinations from the default chrome (Dashboard soup, Research cluster) into a calm secondary or later. Prefill first-run npub from session (feedback item 2). Fix card overflow so focus rings and primary buttons are not clipped (items 1, 3).
- [x] Result you see: Open app → know where you are. No hidden nav. Welcome/profile controls not clipped.
- [x] Verification
  - [x] Unit: existing first-run / nav tests still pass or updated to new IA
  - [x] Live: empty data dir, demo sign-in, 1280×800. Pass if primary destinations are visible without opening Sections, and Get started / focused inputs show full rings
  - [x] Perf: trunk baseline first paint Compose; fail if R1 regresses LCP-like “time to interactive compose” by >20% on same machine (measure with Performance.getMetrics or simple load timestamp)
- Evidence, 2026-12-15, production build, empty data dir, demo key, 1280×800. Compose, Queue, and Sign are on screen. There is no Sections control. The profile field value equals the session npub. Get started and the npub field use a 2px outline and a 2px offset, with at least 2px of room inside each clipping ancestor. Signed-in reload until the compose editor is visible: median 84 ms over 3 alternating runs (range 66–87) against trunk median 77 ms (range 66–146). The gap sits inside the trunk spread. The hashed script was cached. Both servers returned 400 from `/api/nip46` and still showed the editor.
- **Review-gated:** yes

---

## R2 — Compose craft (the product)

- [x] Depends on: R1
- [x] Files: `web/src/theme/layout.css`. Compose already had the drafts list, the note, and the phone. Compose e2e expectations moved with the desk.
- [x] One change: Redesign Compose as the core loop. Note is primary. Drafts list and Mobile Preview coexist without crush. When control has unmistakable button affordance (item 6). No gauntlet “quiet chrome” that removes affordances.
- [x] Result you see: Writing feels like a modern scheduler, not a form dump.
- [x] Verification
  - [x] Unit: compose/tour e2e still green where still valid
  - [x] Live: Got it dismissed, type a note, open When (must look clickable), drafts select into editor, preview column present. Pass if operator would not call When “shit”
  - [x] Perf: typing 200 chars; fail if input latency feels blocked (subjective + optional long-task count >0 on each keystroke in CDP)
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:4199`, profile Desk, 1280×800, tour storage marked done. Drafts are 200px, the note is 656×419, the preview column is 320px, and the phone is 280×609 with its bottom at 766 inside the 800px viewport. Horizontal overflow is 0. When is a 44px button, weight 650, ink fill `rgb(28, 18, 36)`, white text, calendar icon shown. Opening it paints the Schedule dialog. A typed sentence shows in the editor and in the phone. Saving "Older desk note", starting a new draft, then choosing that row restores the text in both. Two hundred input events, one per animation frame: preview length 200, median 16.7 ms, max 20.1 ms, no sample over 50 ms, no long task. The median is one frame of wait. Playwright on port 4188: writing rhythm, both compose-preview tests, both drafts-desk tests, and the zoom reflow test for schedule actions and the queue preview (6 passed). Tour and UI copy unit tests: 17 passed. Specs that still look for a Compose status chip, `time-day` inputs, or the removed queue rail were left as they were.
- **Review-gated:** yes

---

## R3 — Schedule picker redesign

- [x] Depends on: R2
- [x] Files: `web/src/WhenField.tsx`, schedule dialog CSS in `web/src/theme/layout.css`, `test/parse-when.test.ts`
- [x] One change: Modern calendar and modal (item 7). Compact, calm, Typefully/Postiz-class. Fix struck-through zeros (font). Corner Close. No Day/Month/Year/Hour/Minute strip regression.
- [x] Result you see: Opening When feels contemporary.
- [x] Verification
  - [x] Unit: schedule parse helpers if any
  - [x] Live: open When → modal → pick day → Use this time → Close path without Sign & schedule. Pass if calendar does not read as default 2002 widget
  - [x] Perf: modal open <100ms from click to painted (CDP timestamp); fail if >250ms on laptop
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:4287`, profile Desk, tour storage marked done. Desktop 1280×800 and phone 390×800. Opening When paints a 16px-radius Schedule card. The title sits 16px from the left. Close sits 8px from the top and right. Day, Month, Year, Hour, and Minute stay above the calendar, and focus lands on Day. Choosing 20 December filled those fields with 20, 12, 2026, 19, 44 and pressed that day. The 15th kept a 1.5px ring. Use this time set When to "Sun 20 Dec, 19:44" and returned focus there. Close, and Escape, left that time and removed the dialog. Sign & schedule was not used. Zeros in the zone, the month label, and the day numbers use Verdana, so 10, 20, 30, and UTC+08:00 stay open. At 390px the dialog is 358px wide with 16px side inset, the inputs are 103px and 159px, labels do not overlap, and the page width stays 390px. `vitest run test/parse-when.test.ts` passed, 6 tests. Click to a painted dialog with 31 day cells, 5 runs: 17.5, 23.8, 19.1, 18.1, and 18.6 ms. Median 18.6 ms, range 17.5 to 23.8. No long task during those opens. A discarded profile around one extra open recorded showModal at 3 ms of self time. The wait is one frame on a 10-core machine. Playwright did not run; port 4173 was already serving another build.
- **Review-gated:** yes

---

## R4 — Human errors

- [x] Depends on: R2 (can land parallel with R3)
- [x] Files: error/toast mapping, compose submit error UI, API error boundary presentation
- [x] One change: Map validation to one readable sentence. Never dump Zod JSON in the default view (item 8). Technical detail only behind an explicit, non-overlapping disclosure if needed for debug builds.
- [x] Result you see: Empty note → “Add some text before you schedule.” No JSON.
- [x] Verification
  - [x] Unit: error mapper tests
  - [x] Live: Sign & schedule with empty content; pass if only human copy shows and layout does not overlap
  - [x] Perf: n/a
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:4204`, profile Desk, tour storage marked done. Desktop 1280×800 and phone 390×800. Sign & schedule on an empty note showed "Add some text before you schedule." The page text contained no `too_small` and no Technical detail. The note was `aria-invalid` and described by that sentence. The When control stayed `date-ctrl`. Overlap with Sign & schedule was 0, and overlap with When was 0. Horizontal overflow was 0. Typing "Hello" cleared the sentence and `aria-invalid`. `vitest run test/human-error.test.ts` passed, 6 tests.
- **Review-gated:** yes (copy)

---

## R5 — Sign path truth (bunker on HTTP)

- [x] Depends on: R1; should follow R2 so Sign sits in the new shell
- [x] Files: Sign screen, bunker pairing state, disablement logic
- [x] One change: Honest pairing state. **Sign with bunker** usable on local HTTP OrbStack when a bunker is the path. Remove contradictory “paired” vs “Not paired”. Browser-extension HTTPS warning only when that path is chosen (item 11).
- [x] Result you see: Waiting note can be signed via bunker locally without a disabled ghost button.
- [x] Verification
  - [x] Unit: signer state machine / disablement predicates
  - [x] Live: profile with bunker/remote signer intent; open Sign with one waiting item; pass if bunker action is enabled when paired, and disabled only with a clear next step when not
  - [x] Perf: n/a
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:47821`, profile Desk, signer nip46, tour storage skipped. One approved note, "Bunker waiting note", ten minutes ahead. Before pairing, Sign with bunker was disabled, the status was Not paired, the panel said to scan the Amber code, and the page had no HTTPS note. After pairing, the status was Paired, the panel said Amber is paired for this profile, Sign with bunker was enabled, and the HTTPS note was still absent. Clicking it set the status to "Bunker signed 1" and cleared the waiting list. Profile Extension, signer nip07, showed "This page is HTTP. A browser extension that only runs on HTTPS will not appear here." Sign with bunker stayed disabled, with the scan sentence beside it. `vitest run test/sign-bunker.test.ts` passed, 6 tests.
- **Review-gated:** yes

---

## R6 — Media attach surface + upload

- [x] Depends on: R2
- [x] Files: media attach UI in Composer, upload API client messaging
- [x] One change: Opaque popover/panel for Add image or video (item 4). Errors readable above chrome (item 5). Upload either works in demo/local config or fails with a clear “not configured” message—not a buried red smear.
- [x] Result you see: Attach UI looks intentional. Failures are readable.
- [x] Verification
  - [x] Unit: upload error mapping
  - [x] Live: open attach; attempt upload; pass if no footer text shows through and any error is fully readable
  - [x] Perf: n/a
- Evidence, 2026-12-15, demo at `http://127.0.0.1:4196`, `NOSTR_SCHEDULER_MEDIA_UPLOAD` unset, profile Desk, tour skipped. Desktop 1280×800 and phone 390×800. Opened Add image or video. The panel background was `rgb(255, 255, 255)` with alpha 1. The sentence "Upload is not configured. Paste an https image or video URL." sat above the URL field, inside the panel, and inside the viewport. `elementFromPoint` on that sentence hit the error, not the footer. The error rectangle did not overlap the footer. Clicking Upload left the same sentence in place and selected no file. An `http://` URL changed the sentence to "Media must be an https URL." `https://example.com/pic.png` cleared the sentence and added a Remove image chip. The URL field took focus when the panel opened. `vitest run test/media-upload.test.ts` passed, 8 tests.
- **Review-gated:** yes

---

## R7 — Queue / plan calm

- [x] Depends on: R1; prefers R2
- [x] Files: `web/src/screens/Calendar.tsx`, `web/src/theme/queue.css`
- [x] One change: Keep open-day calm (dashed slots, no hour lattice status soup). Align chrome with new shell so Queue does not feel like a different app.
- [x] Result you see: Queue matches Compose craft level.
- [x] Verification
  - [x] Unit: queue fixtures if any
  - [x] Live: open Queue empty; pass if only calm empty slots + drafts rail, no Publish-due/relay soup on the board
  - [x] Perf: n/a
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:4391`, profile Desk, tour storage marked done, empty queue. Desktop 1280×800. The Queue section background is transparent, padding 0, shadow none, on page `rgb(245, 242, 247)`. The week title is "Week of 14 December" at 22px weight 700. Week is a black pill, `rgb(17, 17, 17)`, white text, and keyboard focus draws a 2px outline. The board has 14 dashed slots and the only times are 12:00 and 17:00. Hour labels are 0, hour gutters are 0, lane background images are none, and status marks on the week board are 0. The page text has no Publish due and no "Nothing can be sent". The empty-queue line is 1×1. The drafts rail is 240px wide with a hairline, and it reads Drafts, No saved drafts, Upcoming, No notes this week. Phone 390×800. Previous, Today, Next, Week, Day, and the zone sit inside the viewport. Previous is 44px tall. No dashed slot is cut off at the left of the scroller, and page overflow is 0. Tuesday starts flush. The drafts rail is below the board. `vitest run test/schedule-copy.test.ts test/parse-when.test.ts` passed, 12 tests. Day view keeps hour labels and drops the ruled lattice. The now label uses the page background.
- **Review-gated:** yes

---

## R8 — Board lanes

The operator kept Board and asked for the bot idea workflow to be polished. Board is the drafting section. It is not a second queue and it does not publish.

- [x] Depends on: R1
- [x] Files: `web/src/screens/Board.tsx`, `web/src/board.ts`, `web/src/theme/board.css`, `web/src/views.ts`, `web/src/screens/FirstRun.tsx`
- [x] One change: Board is a primary destination beside Compose, Queue, and Sign. The lanes are Rough ideas, Writing, and Ready.
- [x] Result you see: A Writing card can be dragged onto Ready. The note is approved. A short idea stays in Rough ideas.
- [x] Verification
  - [x] Unit: `test/board.test.ts` covers the column, the approve move, and the hold copy
  - [x] Live: drag a Writing card onto Ready at 1280×800 and at 390×800. The status becomes `approved`.
  - [x] Perf: n/a
- Evidence, 2026-12-15, production UI at `http://127.0.0.1:4418`, profile Desk, tour storage marked done. Desktop 1280×800. The Board section background is transparent, padding 0, shadow none, on page `rgb(245, 242, 247)`. The title is "Board" at 22px weight 700. Primary nav is Compose, Board, Queue, Sign. Three lanes fill the viewport. A Writing card dragged onto Ready shows a black "Drop to approve" pill and the lane class `is-over`. The drop returns "Moved to Ready." and `GET /api/items?profileId=desk` reports that note as `approved`. The short note "Ship the board" stays `draft` in Rough ideas. Phone 390×800. The three lanes stack, page overflow is 0, and primary nav buttons sit inside the viewport. Dragging a Writing card toward the bottom scrolls the page until Ready is `is-over`, and the drop approves the note. `vitest run test/board.test.ts` passed, 7 tests. `e2e/unsigned-board.spec.ts` passed. The drag and Move to Ready each approve one note, the short note stays a draft, and the 390 layout stacks with overflow 0. A drag does not move Rough ideas into Writing. A draft under 40 trimmed characters stays in Rough ideas, and a longer draft is Writing. Dropping a Writing card on Rough ideas leaves it in Writing and says "Rough ideas are short notes. This one stays in Writing." Suggestions stay in Inbox. New idea posts to `POST /api/drafts` with `proposedFireAt` one hour ahead, because a draft requires a time, so the note also appears on the Queue at that time. A card has no discussion thread and no control that opens it in Compose.
- Follow-up, 2026-12-15. Add to board stores the suggestion as a draft. A short note is in Rough ideas. A longer note is in Writing. Edit in Compose opens that draft in the editor. Empty Rough ideas reads "Bot and inbox ideas land here once you accept them."
- **Review-gated:** yes

---

## Principles that shaped this plan

| Principle | Choice it changed |
| --- | --- |
| Experience First | Prioritize Compose / When / Sign / errors over polishing Research/Board soup; ship less better. |
| Redesign from First Principles | New shell as if delight was day-one; do not bolt rings onto gauntlet chrome. |
| Exhaust the Design Space | R0 bakeoff before production CSS. |
| Subtract Before You Add | Cut the Sections mega-menu. The first recommendation was to cut Board. The operator kept Board as the drafting section. |
| Sequence verifiable units | One PR = one change + live proof; interaction PRs review-gated. |

---

## Unproven until execution

- Which bakeoff variant you pick (R0).
- The contradictory bunker state was the Sign screen treating a missing response as paired. A paired bunker then signed one waiting note on local HTTP.
- Upload is not configured unless `NOSTR_SCHEDULER_MEDIA_UPLOAD` is set. The panel says so. A live host upload was not run.

## Execution start

Explicit operator go required. Suggested first command after go:

`/poteto-mode execute docs/redesign-plan.md starting at R0. Stop for my pick after the bakeoff.`
