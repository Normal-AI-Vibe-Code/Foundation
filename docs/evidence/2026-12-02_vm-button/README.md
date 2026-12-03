# One VM button: Docker, Kiri or QEMU, light to heavy — 2026-12-02

Josh: "The VM feature should probably just be one button, with the ability to run a docker, kiri or QEMU VM in the drop down, possibly with light medium and heavy icons."

| | What | How it was checked |
|---|---|---|
| 01, 02 | The section bar's VM button pressed on the grid: Docker · Light, Kiri · Medium, QEMU · Heavy, the first focused, inside the window | `e2e/section-tools-fold.spec.ts` (*one VM button*), real Chromium, its own server and data |
| 03 | After the picks: Docker made a machine card with `engine: "docker"`; End + Enter on QEMU made the full-OS card (`wantVm`) | the store, polled in the same spec |
| 04, 05 | The `#/design` specimen (Chrome on call), day and night: weights read in both after mixing the moss toward ink | Playwright screenshots against `npm run dev` |
| 06, 07 | The folded ⋯ sheet: the VM as three tiles with their weights | same |

Also: `npm run typecheck`, `npm test -w @foundation/client` (442 pass; `test/menu.test.ts` updated for the right-click menu's three VM rows). `e2e/pointer.spec.ts` 3 still fails further on, at a keyboard walk that predates this change (SPEC §7).
