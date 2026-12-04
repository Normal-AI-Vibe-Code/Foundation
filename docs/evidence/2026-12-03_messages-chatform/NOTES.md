# Messages: ChatForm on flowform-server, read-only preview (2026-12-03)

The plan is `docs/messages/gap-map.md` §2. This is step 1 (Read): ChatForm, Josh's chat UI, reads flowform-server's
`/me/message-contacts`, `/me/conversations*` and the `/ws/me` socket through the app's Rust backend
(`src-tauri/src/flowform/chat.rs`; the page never holds the token), mapped by `src/backend/chat/`. Every write is off
and grayed out: no send, no reaction, no read mark (so Flowform's unread counts are untouched), no new conversation.

## Checks

| check | how | result |
|---|---|---|
| adapter: shapes, Electron's rich text ⇄ markdown, mentions, 100 reaction names, routes, read-only refusals, `/ws/me` → ChatForm events | `apps/client/test/chat-flowform.test.ts` (16) | pass |
| Rust: allow-list, typing-only frames, status frames, gates, a live fake `/ws/me` that drops and reconnects | `cargo test` (28 in all) | pass |
| real Rust backend + local flowform-server: a DM from a second person shows (rich text drawn), a new message arrives live, the socket drops and ChatForm reconnects and hears the next one, only GETs were sent, the server's unread count is untouched, no token in the page | `e2e/flowform/messages-read.spec.ts` | pass |
| M1's shell checks still pass (chat is now ChatForm, read-only) | `e2e/flowform/m1-shell.spec.ts` (3) | pass |

| shot | what |
|---|---|
| e2e-01-read-only-dm.png | the DM from editor2: plain and Electron-formatted (bold, a list) messages; the composer says "Read-only preview" |
| e2e-02-live-and-reconnected.png | the same DM after a message arrived live and another after the socket was dropped and reopened |

Run the e2e: `FLOWFORM_SERVER_BIN=<flowform-server feat/local-dev-server>/target/debug/flowform-server npx playwright test -c e2e/flowform/playwright.config.ts` (from `apps/client`).

## Known gaps (on purpose, for now)

- Read marks are approximated: the server says how many are unread, not where the mark is, so the "new" line sits
  before the newest message when any are unread.
- Attachments show as a note naming the file; Foundation's interaction questions as a muted note.
- Search, mentions, threads list, pins, edit, delete, typing: grayed out ("To be implemented"). Edit, delete and
  typing turn on when the server lists them in `x-flowform-messaging-features` (an assumed contract, gap map §3).
