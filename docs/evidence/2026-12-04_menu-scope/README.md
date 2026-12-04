# 2026-12-04 · menus say what they're for; a dismissed menu changes nothing

Josh: "There is a weird interaction after you cancel out of a context menu click that it grabs the grid for
panning", "The formatting right context menu for notes is too long … also clean up what happens after you dismiss
it without action", "There should be another visual indicator below the cursor that you are opening another type
of context menu … please do that in other places of the interface as well."

Checked in the built-in browser on an isolated copy (:1440 / :4420), day and night, and by
`e2e/pointer.spec.ts` 3c (plus 3, 3b, day and night), `timeline-live.spec.ts` and `note-pages.spec.ts`.

- The pan: on the Mac a right press opens the menu at once and the menu's backdrop takes the release, so the grid
  never heard it and its half-started pan woke on the next move. A/B in the page (right press, release on the
  backdrop, click outside, move with no button): before, the camera moved 200 px and stayed `panning`; after, it
  holds still. Right-drag and middle-drag still pan.
- 01, 10: a note's words, a word selected: the tab reads SELECTED TEXT “company's”; marks, blocks, clipboard and
  size, and the card's own actions are four lines of buttons (was ~30 rows). Pressed marks show on.
- 02, 12: the words wear the ring (inside the card), and keep it while the keys are in the menu.
- 03: a section's menu: SECTION E1:E2 · Asks & agents, the section ringed.
- 04: the same note's card (its bar): NOTE · Start here, the whole card ringed. The heading moved into the tab.
- 11: the keys walk the lines (↓ → ↑ End); each button names itself on roll-over.
- Dismissed (Esc or a press outside): a note that wasn't being written is left unfocused with nothing selected; one
  that was is still written in, its selection as it was. Focus never stays on a fading menu button.
- 20, 21: the note menu specimen on #/design, day and night.
