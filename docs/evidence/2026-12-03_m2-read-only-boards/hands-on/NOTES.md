# M2 hands-on: the real desktop app against a local flowform-server (2026-12-03)

The real Tauri window (`tauri build --debug --no-bundle`, `VITE_FLOWFORM_SERVER=http://127.0.0.1:18734`),
driven with synthetic mouse and keys, against `local-server.mjs --port 18734 --live --seed-media
--data <dir>` (flowform-server `feat/m2-v6-rooms` 0ec195e, debug; live mode; a picture behind the
seed's image key; rooms kept across a restart). The second client is `examples/flowform_peer.rs`
(Electron's protocol). The token is in the real macOS keychain. Shots show only the app window.

| # | check | result | shot |
|---|---|---|---|
| 1 | launch: sign-in page, **no update prompt** (M1 offered "Foundation 0.3.77") | pass | 01 |
| 2 | editor (owner): the room opens as its board, "Live · Read-only · Owner"; all cards drawn, the picture through a presigned URL | pass | 02, 14 |
| 3 | presence: a second client (viewer@flowform.test) joins; its avatar shows in the bar | pass | 03 |
| 4 | live: the editor's Electron-protocol client edits the text card twice; the board follows | pass | 04, 05 |
| 5 | viewer write from the second client (`--write` as viewer): the room keeps the editor's text (`edit_landed=false`) | pass | 06 |
| 6 | server stopped: the pill says "Reconnecting in N s", the board stays as it was | pass | 07 |
| 7 | server stopped: the server panel says "Signed in · can't reach the server" (M1 said "Signed in") | pass | 08 |
| 8 | server restarted on the same data: back to Live by itself; the panel says "Signed in" | pass | 09 |
| 9 | live after the reconnect: a new edit reaches the board | pass | 10 |
| 10 | viewer in the app (email sign-in): "View only", "Live · Read-only · Viewer" | pass | 11 |
| 11 | viewer in the app: ticking a to-do, typing into the text card and dragging a card change nothing; the room on the server still reads the editor's text | pass | 12, 13 |

Found by this run (fixed before these shots, see `../NOTES.md`): the app crashed on opening a
room (`flowform_open_room` ran outside Tokio).

Not covered by hand: a 409 (no unmigrated room in the dev seed; covered by `room_tests.rs` and
`room-frames.test.ts`), maintenance (blocks sign-in too; unit tests).
