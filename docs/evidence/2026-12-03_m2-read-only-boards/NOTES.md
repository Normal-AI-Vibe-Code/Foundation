# M2: rooms as read-only boards (2026-12-03)

Normal-Flowform/flowform-monorepo#473. Against flowform-server `feat/m2-v6-rooms` (0ec195e),
debug build, local and seeded (`apps/client/e2e/flowform/local-server.mjs`); the server
branch was not changed.

| folder | what |
|---|---|
| `e2e/` | `m2-board.spec.ts`: the seed room as its board (all 18 kinds), the three "To be implemented" notes, a viewer's change snapping back, a second client's presence and live edit |
| `m1-shell/` | `m1-shell.spec.ts` re-run for M2: the room now opens as its board (`02-room-board.png`), the rest as in M1 |
| `design/` | `#/design`: the room's states and the "can't reach the server" switch, day and night |
| `hands-on/` | the real desktop app against a local server ([NOTES.md](hands-on/NOTES.md)) |

## Runs

- `cargo test --lib` (src-tauri): 29 passed. `cargo clippy --all-targets`: clean.
- `npm test`: client 474 passed, 1 skipped, 0 failed; server 745 passed, 7 skipped, 4 failed:
  the 3 known `local-vms.test.ts` failures (QEMU, low disk) and a `chatagents.test.ts` T3
  case that passes on its own (11/11) and failed only under the full run's load. No server
  code changed on this branch.
- `npm run typecheck`: clean.
- flowform e2e (`npx playwright test -c e2e/flowform/playwright.config.ts`): 6 passed, twice
  in a row (≈45 s).

## Found on the way

- **Closing a room closed the next one.** `flowform_close_room` closed by room name, so a
  page that reopened the same room (a reload) could have its new stream closed by the old
  link's late close: after a reload the room showed as an empty, offline local board. Each
  open is now its own stream id, and close takes that id (service, commands, harness, shim).
- **The real app crashed opening a room.** `flowform_open_room` was a sync command, so it ran
  on the main thread outside Tokio and `tokio::spawn` panicked. The e2e harness runs inside
  Tokio and couldn't see it; the hands-on run did. The command is async now.
- **Peers are named by the server.** The `PeerJoined` name is the account's
  (`viewer@flowform.test`), not the name the client sent in `Hello`/presence.
