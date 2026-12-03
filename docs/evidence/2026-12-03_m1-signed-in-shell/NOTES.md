# M1: the signed-in shell (2026-12-03)

Captured by `apps/client/e2e/flowform/m1-shell.spec.ts` against a local, seeded
flowform-server (debug build of `feat/local-dev-server`, dev sign-in), the app's Rust
backend behind the page (see `docs/flowform-transport.md`, "The M1 end-to-end check").

| shot | what |
|---|---|
| 01-signed-in.png | after dev sign-in through the loopback callback: the shell; Today is "To be implemented" |
| 02-room-placeholder.png | the board list is `GET /rooms`; the room opens as its placeholder (name, Owner, id, M2) |
| 03-server-switch.png | the side pane's server switch with the `/auth/me` profile and Sign out |
| 04-chat-to-be-implemented.png | ChatForm grayed out and labelled |
| 05-signed-out.png | after Sign out (`POST /auth/logout` confirmed): the sign-in page |
| 06-viewer-room.png | viewer@flowform.test sees the same room as Viewer |
| 07-update-required.png | a server whose minimum client is 99.0.0: the update gate, from a real 426 on `/rooms` |

Run: 3 passed (≈23 s). The desktop app (`tauri build --debug --no-bundle`) starts and shows
the sign-in page aimed at production.
