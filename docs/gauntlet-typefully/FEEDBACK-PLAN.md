# Post-gauntlet feedback plan

Captured while testing the reset OrbStack build (`http://127.0.0.1:4173`, bundle `index-DrXW-Kcu.js`). **Do not implement until kickoff.**

## Status

- Collecting complete enough for redesign planning
- Dev kickoff: not started
- Approach plan: `docs/redesign-plan.md` (poteto multi-phase plan; do not implement until go)

## Overall verdict (tester)

The app feels extremely poor end-to-end: dreadful UX, dated/ugly UI, not something people would choose to use. Treat items below as symptoms of a craft/taste failure, not isolated polish nits.

**Direction:** full product redesign — not a patch list on the current chrome. The whole app needs to be redesigned; incremental nits alone will not salvage it. Kickoff should treat craft reset / redesign as the primary workstream, with broken flows (Sign, Upload, Board) fixed inside that new shell rather than polishing the current one.

## Items

1. **Welcome — Get started button border clipped**  
   On the welcome card (“Scheduler” / “Schedule notes you sign.”), the purple **Get started** button’s outline/border is cut off on the left, right, and bottom (looks like overflow or insufficient card padding).  
   Screenshot: `assets/file-68056481d24c95eaf350a8ba6d2b654e-f87c1c4c-fbcc-4d3f-acf6-eaf3903ed81a.png` (session assets).

2. **Your profile — npub should come from sign-in**  
   On first-run “Your profile”, do not make the user re-enter Public identity (npub). This is sign-up after they already signed in — prefill with the key used at login (and keep Change if they need another).  
   Screenshot: `assets/file-d81b6463bade78ce55d0ac9b74856612-8c2235db-0b73-43ac-83a2-daba4a1773c0.png` (session assets).

3. **Your profile — focused input border clipped**  
   Same clipping pattern as item 1: the purple focus ring on **Public identity (npub)** (and likely other fields/buttons on the card) is cut off top/bottom — card overflow or padding too tight for outlines.  
   Same screenshot as item 2.

4. **Add image or video — text shows through / not a clear surface**  
   Opening Add image or video looks sloppy: underlying chrome (e.g. fragments like “5”, “L:”) paints through behind the URL field / Add / Upload controls. Either give it a proper opaque popover/panel (surface, padding, elevation, clear edge) so it reads as a deliberate overlay, or stop stacking it over live footer text.  
   Screenshot: `image-884943fb-9d03-44cc-8533-8a4a3708a468.png` (session assets).  
   **Impl note:** when fixing, use the modern-web-design skill (mandatory for HTML/CSS/clientside work).

5. **Add image or video — Upload fails; error hidden**  
   **Upload** does not work. A red error appears but is stacked *behind* the URL row / Add / Upload controls (and under the When date chrome), so the user cannot read it. Fix upload (or surface a clear, readable failure reason) and stop burying errors under the attach UI.  
   Screenshot: `image-878031af-df70-4565-825e-7974b1981319.png` (session assets). Related to item 4 stacking.

6. **When date — no button affordance**  
   The scheduled-time control (“Tue 15 Dec, 11:02” in a thin mono outline) does not read as clickable. No clear button cue (label like When, chevron/calendar icon, filled or raised control, hover/focus affordance). Make it obvious this opens the Schedule picker.  
   Screenshot: `image-e8c1ccfb-81ea-4dad-9959-6c12024f89d5.png` (session assets).

7. **Schedule modal — calendar looks dated / low quality**  
   The Schedule picker calendar (month grid, day cells, selected day, overall chrome) reads like an old default date picker — cramped, plain, unpolished — not a modern scheduling UI. Redesign the calendar (and polish the modal surface around it) to match Typefully/Postiz-level calm. Also note struck-through zeros in timezone (“UTC+08:00”) and day numbers (10/20/30) — likely font/CSS (e.g. mono zero or unintended line-through).  
   Screenshot: `image-6f25691c-db2a-45d5-963d-2c29e2ca4f2b.png` (session assets).  
   **Impl note:** modern-web-design skill; compare to Typefully Schedule modal + Postiz if useful.

8. **Errors — raw Zod/JSON dumped at the user**  
   Failure UI is unacceptable for humans: human line (“Check the text and the time…”) collides with a “Technical detail” box, and the expanded detail dumps raw validation JSON (`too_small`, `path: ["draft","content"]`, etc.) into the compose chrome. Present one clear, readable error (e.g. empty note / missing content); keep technical payloads out of the default view (dev-only / collapsed properly if needed). Layout must not overlap the message.  
   Screenshot: `image-dd4bb698-42b4-4881-a8f2-64f4f6e0160c.png` (session assets).

9. **Nav — Sections popover hides structure**  
   Stashing Dashboard / Inbox / Compose / Board / Sign / Queue / … behind a **Sections** button + floating popover is a poor information architecture. Hiding the nav structure makes the app harder to scan and feel incomplete. Prefer a calm always-visible (or clearly structured) nav pattern closer to Typefully Write | Plan | Analyze — not a mega-menu dump over Drafts.  
   Screenshot: `image-daec0638-0027-4e78-8cb3-ae3cee014669.png` (session assets).

10. **Board — doesn’t behave like a normal board**  
    Board (Rough ideas / Writing / Ready) looks like static columns, not a usable kanban: missing normal board affordances (drag between columns, clear drop targets, add-to-column, card actions, cursor/hover cues). Feels flat and non-interactive. Make it work like a normal board people already know.  
    Screenshot: `image-5df310ee-7e09-4e0c-80fa-8029699084c6.png` (session assets).

11. **Sign — page broken; Sign with bunker disabled**  
    Signing flow doesn’t work for the tester. **Sign with bunker** is disabled while a note is waiting. Sidebar contradicts itself (“A remote signer is paired for this profile.” vs **Not paired**). Also shows “No browser signer” / HTTP toast noise. Local OrbStack is HTTP by design — bunker path must still be usable and state must be honest and actionable.  
    Screenshot: `image-c05af798-ead8-4d8e-a818-0005e27bc22a.png` (session assets).

12. **Overall — full redesign, not polish**  
    Whole product feel is beneath a shippable scheduling app. Tester direction: redesign the entire app — current UI is awful. Do not plan a nit-pass on the existing shell; plan a craft reset (modern-web-design + ui-taste + Experience First under `/poteto-mode` or equivalent), then re-home critical flows. No more gauntlet geometry wins as the quality bar.

## Impl defaults (for kickoff)

- Always use the **modern-web-design** skill for UI/CSS/clientside fixes in this plan.
