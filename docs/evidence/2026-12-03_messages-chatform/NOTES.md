# Messages: ChatForm on flowform-server (2026-12-03)

The plan is `docs/messages/gap-map.md`. ChatForm, Josh's chat UI, reads and writes flowform-server's
`/me/message-contacts`, `/me/conversations*`, `/me/messaging/capabilities` and the `/ws/me` socket through the
app's Rust backend (`src-tauri/src/flowform/chat.rs`; the page never holds the token), mapped by
`src/backend/chat/`. Bodies go in Electron's format (`flowform-rich-v1` when formatted, plain text otherwise);
mentions are Electron's plain `@Display Name`.

Two builds of the same code:

- **Read-only preview** (`VITE_CHAT_READ_ONLY=1`): every write off and grayed out: no send, no reaction, no read
  mark (Flowform's unread counts don't move), no new conversation. Aron's `~/Applications/Foundation Preview.app`
  is this build, with M1 and M2 merged in locally (`preview/aron`, not pushed).
- **Send** (the default): sending, thread replies, reactions (the server's 100 names), read marks; edit and
  delete where the server's capabilities list them.

## Checks

| check | how | result |
|---|---|---|
| adapter: shapes, rich text ⇄ markdown, mentions, reactions, routes, read-only refusals, `/ws/me` events, capabilities (edit `PATCH`, delete tombstone, `after=` catch-up), older servers' shapes, unknown kinds, no contact list, a non-list answer, log lines without content | `apps/client/test/chat-flowform.test.ts` (24) | pass |
| Rust: allow-list, typing-only frames, status frames, gates, a fake `/ws/me` that drops and reconnects; `chat.log` routes and shapes carry no content; a server switch closes the last server's socket (even when the new open fails); a socket nobody listens to closes | `cargo test` (34, with every command granted), clippy clean | pass |
| what this app writes, Electron's own `message-body.ts` reads as meant and re-encodes identically; what Electron writes, this app sends back unchanged (bold, italic, bold-italic, underline, strike, code, links, quotes, lists, code blocks, unicode) | `e2e/flowform/electron-compat.ts` (manual; needs a flowform-monorepo checkout) | 15 pass; found and fixed bold-italic |
| real Rust backend + local flowform-server, two people: read (Electron's rich text drawn), live, socket dropped and reconnected, send (rich and plain, one message per send), thread reply, reactions both ways, read mark (Electron's unread goes to 0) | `e2e/flowform/messages.spec.ts` | pass |
| edit and delete both ways (on the server worker's `feat/messages-server-gaps` build, `f638555`); skipped on a server without `/me/messaging/capabilities` | `messages.spec.ts` | pass |
| switching between two local servers: ChatForm shows only the new server's conversations, every call and the socket go to it | `messages.spec.ts` | pass |
| a refused conversation list is said on the page with the server's reason and Try again, never an empty list | `messages.spec.ts` | pass |
| M1's shell checks | `e2e/flowform/m1-shell.spec.ts` (3) | pass |

| shot | what |
|---|---|
| e2e-01-read-only-dm.png | read-only: a DM from editor2, plain and Electron-formatted; the composer says "Read-only preview" |
| e2e-02-live-and-reconnected.png | read-only: a message arrived live, another after the socket was dropped |
| e2e-01-dm-read.png | Send build: the DM opened (marked read on the server) |
| e2e-02-sent-reacted-thread.png | sent with formatting, reacted both ways, replied in a thread |
| e2e-03-edit-delete.png | editor2's message edited (from the API, as Electron would) arriving live |
| e2e-04-switched-server.png | after switching to the second local server: only its conversation |
| e2e-05-list-error-said.png | a refused list, said on the page |

Run the e2e (from `apps/client`):
`FLOWFORM_SERVER_BIN=<flowform-server checkout>/target/debug/flowform-server npx playwright test -c e2e/flowform/playwright.config.ts`
(edit and delete run on a `feat/messages-server-gaps` build and skip on others).

## The preview on production (Aron, 2026-12-03)

Signed in to `server.formresearch.ai`, the first preview showed an empty ChatForm with no error. A first round of
fixes came from reading flowform-desktop's wire schemas: Electron's defaults for missing fields, a failed list said on
the page, a socket closed on a server switch, and `chat.log`. The second build then said why on the page:
**"flowform_chat_call not allowed. Command not found"**. `build.rs`'s app manifest and the window's capability
listed M1's commands only, so Tauri refused every chat command in the real app. The e2e harness calls the Rust
service directly and never meets that list, so every test passed. (No `chat.log` appeared because the logging
command was refused too.)

Fixed in `93695dd`: the five chat commands are in the manifest and granted, and a `lib.rs` test checks every
command in the handler list is both (it fails on the old files). `flowform_chat_open` is now async: a sync command
runs on the main thread, where the socket's `tokio::spawn` panics.

Checked with the installed `~/Applications/Foundation Preview.app` (rebuilt from `preview/aron` `86e8424`). On
launch it resumed its saved server, production, before it could be switched to the local one. `chat.log`: contacts 200
(25), capabilities 404 (edit and delete stay off), `kind=dm` 200 (7), `kind=channel` 200 (2) → 9 shown, socket live,
one conversation's messages 200. GETs only: no writes, no read marks. The app was quit right after; no screenshot of
production is kept.

## Not done (and why)

- **Hands-on in the real window for Send.** The real app was not driven by hand for Send: Aron's screen was in
  use (his preview, his Electron), and an early attempt to capture the Tauri window gave a black frame. The e2e
  above drives the same frontend over the app's real Rust backend (`flowform::service`, the code behind the Tauri
  commands) against a real flowform-server, two people at once.
- **Tauri ⇄ Electron with both apps open.** Electron is Aron's production app; it wasn't pointed at a local
  server. Compatibility is checked against Electron's own body code (above) and its wire schemas.
- **Typing**: no server side yet (gap map S2); grayed out.
- **Attachments**: a note naming the file (Phase C).
- Seen while testing: ChatForm's "More" menu on the last message keeps moving (Playwright: "not stable"), so the
  e2e presses Remove from the keyboard. ChatForm's own positioning; not looked into.
