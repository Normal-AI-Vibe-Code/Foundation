# The flowform-server transport (M0-D spike, M1 shell, M2 read-only boards)

Tracking: Normal-Flowform/flowform-monorepo#470 (spike), #472 (M1) and #473 (M2), epic #465. The Tauri
app's Rust side signs in to **flowform-server** and syncs a room over flowform's bincode
protocol. Since M1 it is the only server the app talks to: the bundled Node sidecar is gone
(`apps/server` stays as source), and the webview loads the built frontend from Tauri's own
scheme. See "M1: the signed-in shell" and "M2: rooms as read-only boards" below.

flowform-server sends no CORS headers, so **the webview never talks to it**: every HTTP
request and the room WebSocket go from Rust (`reqwest`, `tokio-tungstenite`). The session
token stays in Rust; the webview gets room events, including the raw Yjs update bytes.

## Code

`apps/client/src-tauri/src/flowform/`

| file | what |
|---|---|
| `auth.rs` | Loopback sign-in: listen on `127.0.0.1:<random>`, open `{server}/auth/google/start?cb=http://127.0.0.1:<port>/done/<nonce>[&login_hint=]`, take `session_token` only from a GET to that exact path (anything else 404s), answer 302 to `/auth/native/result?status=ok\|failed`. 120 s timeout. |
| `http.rs` | REST client: `x-flowform-client-version` on every request; 426 → update required (`x-flowform-min-client-version`), 503 + `x-flowform-maintenance: 1` → maintenance, 401 → session rejected, 403/404 → room unavailable. `GET /maintenance`; presigned media (`GET /media/url?key=`) and room assets (`GET /rooms/<room>/assets/<fileId>/url?role=`). |
| `room.rs` | One room, **read-only** (M2): `GET /ws/:room` with bearer, client version and `x-flowform-board-capability: foundation-v6` (no `plane-v1`, no epoch); frames are a board only if the 101 echoes `foundation-v6`. `Hello` → `Welcome` → `DocSyncRequest` (empty state vector) → `DocSyncResponse` applied to a **new** yrs `Doc` per connection → live `DocUpdate`s and peers. Commands are presence and close only: no `DocUpdate` is ever sent. Ping every 20 s, 60 s activity timeout, reconnect with backoff; 409 / 403 / 404 end as "not migrated" / "not a member" / "unknown room", 401 / 426 end as gates, 503 maintenance parks. Tests: `room_tests.rs` (a fake server). |
| `backoff.rs` | Reconnect pacing (port of the desktop's `backoff.ts`). |
| `summary.rs` | Root names and counts of a doc, client-id width of an update; never values. |
| `keychain.rs` | The session token in the OS keychain (`keyring`: macOS Keychain, Windows Credential Manager, Secret Service), one entry per server origin under `co.normallab.foundation.flowform-session`. A `TokenStore` trait with an in-memory store for tests and the e2e harness. A damaged entry is deleted on load. |
| `service.rs` | `FlowformService`: sign-in begin/poll/cancel, session restore (`/auth/me`), `GET /rooms`, sign-out, open/close a room; refusals become `ShellError` (`updateRequired`, `maintenance`, `signedOut`, …). A 401 forgets the kept session; a gate keeps it. |
| `commands.rs` | Thin Tauri commands over the service: `flowform_sign_in_begin`, `_poll`, `_cancel`, `flowform_session`, `flowform_list_rooms`, `flowform_sign_out`, `flowform_open_room` (read-only, raw-bytes `Channel<InvokeResponseBody>`, async so its Tokio task has a runtime; returns a stream id), `flowform_close_room` (that stream id), `flowform_media_url`, `flowform_asset_url`, `flowform_ping`. The page names the server on every call; the token never crosses into it. |

Webview side: `apps/client/src/flowform/roomBridge.ts` (each channel message is an
ArrayBuffer whose first byte says what follows: 0 event JSON, 1 synced, 2 a Yjs v2 update,
applied with `Y.applyUpdateV2`), `yjsSummary.ts` (the TS twin of `summary.rs`). Since M2,
opening a room opens the bridge (see below).

`flowform-protocol` comes from the `form-industries` Cargo registry (index in
`.cargo/config.toml`, no token in the repo). Locally Cargo needs a token for that registry
in your own Cargo credentials; the desktop release workflow passes
`secrets.HYPERFORM_CARGO_TOKEN` as `CARGO_REGISTRIES_FORM_INDUSTRIES_TOKEN`.

## Running the headless check

Start a dev flowform-server (branch `feat/local-dev-server`, `seed-dev`, `FLOWFORM_DEV_SIGN_IN=1`), then:

```
cd apps/client/src-tauri
FLOWFORM_SERVER=http://127.0.0.1:<port> cargo run --example flowform_headless -- --dump /tmp/ff-interop
cd .. && FLOWFORM_INTEROP_DIR=/tmp/ff-interop node --test --import tsx test/flowform-yjs.test.ts
```

`--watch <secs>` instead follows the viewer's session only (stop and start the server to see
a reconnect). Evidence: `docs/evidence/2026-12-03_flowform-transport/NOTES.md`.

## Wire facts learnt (not in the brief)

- **Yjs payloads are update encoding v2**, state vectors too (`diff_v2`, `apply_update_v2`
  on the server; the desktop's `encodeStateVectorV2`). In yjs that is `Y.applyUpdateV2`.
  `Y.applyUpdate` (v1) on these bytes throws nothing and leaves the doc **empty**.
- The server waits up to 10 s for a first client frame (any `ClientMsg`) before it joins
  the socket to the room and sends `Welcome`; `Hello{display_name: None}` is that frame.
- Writes are fenced by the layout lease: a plane room (epoch ≥ 1) drops a writer that
  didn't declare `plane-v1` + the current epoch (+ `frame-lattice-v1` for lattice rooms),
  or that writes before its `DocSyncResponse`. There is no error frame: the socket closes.
- A viewer's `DocUpdate` is dropped silently and the socket stays open.
- yrs 0.28 `small-client` and yjs 13.6 both use 32-bit client ids; every id in the seeded
  room fits u32.

## M1: the signed-in shell

What M1 did from the spike's list: registry dependency; `wss://` over rustls with the
platform verifier; raw-bytes room channel; keychain token and sign-out (`POST
/auth/logout`, best effort, and the keychain entry goes either way); 426 / maintenance /
signed-out as UI states. Writers, presence, `/media/*` and pinning yrs are M2.

**Client version.** `x-flowform-client-version: 2.1.0` (`flowform/mod.rs` `CLIENT_VERSION`),
the Electron flowform-desktop's current line, so the server's minimum treats both apps the
same. Raise it with the Electron line.

**The backend seam** (`apps/client/src/backend/`). Josh's UI keeps calling `api()` and
friends in `lib/api.ts`; they go through `backend.request`, which maps the few routes
flowform-server answers to Tauri commands and rejects everything else with
`NotImplementedError` (status 501, message "To be implemented"):

| Foundation route | flowform-server, from Rust |
|---|---|
| `GET /api/me` | `flowform_session` → `/auth/me`, mapped to Josh's `UserInfo` |
| `GET /auth/config` | synthesized (Google sign-in; dev sign-in on loopback servers) |
| `GET /api/boards` | `flowform_list_rooms` → `GET /rooms`, each room a grid row (owner → admin, editor → member, viewer) |
| `POST /auth/logout` | `flowform_sign_out` |

`guard.ts` (installed first in `main.tsx`) stops any `fetch`, `WebSocket`, `EventSource` or
XHR aimed at Foundation's own paths or Josh's old server addresses, answering 501, so a
surface we missed fails as "To be implemented" instead of reaching an old server.
`gates.ts` turns `updateRequired` / `maintenance` into the full-window `GateScreen` and
`signedOut` into the sign-in page. `targets.ts` is the server switch's list: production
(`https://server.formresearch.ai`), a local server (default `http://127.0.0.1:1234`), or
any address typed in.

**Grayed out, labelled "To be implemented"** (`surfaces.ts`; Josh's code stays, not
rendered): opening a room (M2 draws it; the placeholder shows its name, your role and id),
Today, ChatForm, Search, agent sessions, agents and the council, tools (browser, terminal,
machines), making a grid / deck / page / note (buttons dimmed), and Settings tabs except
General and Releases (agents, avatars, plan, design grid, services, places, renderer).
Uploads, agent streams, file fetches and the event stream reject as not implemented.

## Running the app against a local server

```
# flowform-server (feat/local-dev-server), debug build, its own port and data:
FLOWFORM_SERVER_BIN=<checkout>/target/debug/flowform-server \
  node apps/client/e2e/flowform/local-server.mjs --port 18734
# then the app; pick "Local" (or type http://127.0.0.1:18734) in the server switch
npm run tauri dev -w @foundation/client
```

`local-server.mjs` seeds `dev-every-kind` with `editor@flowform.test` (owner) and
`viewer@flowform.test` (viewer), turns on dev sign-in, and removes its temp folders when it
stops (a run killed hard is swept by the next one).

## The M1 end-to-end check

WKWebView (the Tauri window on macOS) can't be driven by Playwright, so the check drives
the same frontend in Chromium with the app's **real Rust backend** behind it:
`examples/flowform_harness.rs` serves `flowform::service` (the code behind the commands,
with an in-memory token store) on loopback, and `e2e/flowform/tauriShim.ts` gives the page
`__TAURI_INTERNALS__`, forwarding each command there. Every request to flowform-server
still goes from Rust. Two real servers run: one plain, one with
`FLOWFORM_MIN_CLIENT_VERSION=99.0.0` for the 426 gate (`/auth/` is exempt, so sign-in
works and `/rooms` is refused).

```
cd apps/client
FLOWFORM_SERVER_BIN=<checkout>/target/debug/flowform-server \
  npx playwright test -c e2e/flowform/playwright.config.ts
```

It covers sign-in → board list → room placeholder → profile → session restore on reload →
a grayed-out surface → sign-out (server confirmed, session gone), a viewer's role, and the
update gate. Maintenance is covered by the Rust and TS unit tests only (a real maintenance
window would also block sign-in). Shots: `docs/evidence/2026-12-03_m1-signed-in-shell/`.

## M2: rooms as read-only boards

flowform-server converts a migrated room to Foundation's v6 board (schema 7: `meta`, `grid`,
`sections`, `objects`, `cells`, `noteText`, `arrows`, `legacy`, `activity`) and serves it on
the room socket to a client that asks for `foundation-v6`. M2 shows it in Josh's board UI,
read-only.

**Rust** (`room.rs` above). Every connection starts from an empty doc: after a reconnect the
server's board may be a different history (the room migrated again), so nothing is merged.
The first whole board after each `DocSyncResponse` goes to the page as frame 1, live updates
as frame 2. There is no write path: the session's only commands are presence and close.

**Page.** `flowform/roomBridge.ts` `FlowformRoomLink` holds one room's stream (state, peers,
the pending board). `sync/board.ts`: in the desktop app every board is a room; `BoardSync`
takes the link, is always read-only (local edits snap back with "Read-only for now"), and a
whole board after a reconnect makes a **new** `BoardSync` on a new `Y.Doc` that takes over the
link (`replaceBoard`). `peers()` are the room's peers by the name the server gives them
(their account); cursors are not drawn (Electron's coordinates are its own canvas's).
`backend/RoomState.tsx` (+ `roomView.ts`) draws the room's state: a pill on the board
("Live · Read-only · Owner", "Reconnecting in N s", "Maintenance") or a card ("Opening…",
"Not available yet" for 409, not a member, unknown room).

**Kinds.** Each object keeps `flowform: {kind}`. The three no client draws yet (floor plan,
camera feed, board jump) arrive as notes with `placeholder: {kind}` and "**To be
implemented:** …" text; `NoteView` grays them (`.is-tbi`, `data-tbi-kind`). `canvas_grid`
is a Frame section.

**Media.** `flowform/media.ts`: `flowform-media:<key>` → `flowform_media_url` →
`GET /media/url?key=`; a file panel's `fileId` → `flowform-asset:<room>/<fileId>?role=` →
`flowform_asset_url` → `GET /rooms/<room>/assets/<fileId>/url?role=source|display|thumbnail|playback`.
Presigned URLs are cached until a minute before they expire. `useFileSrc` and `PanelView`
use them; images skip the LOD pipeline.

**Server reachability.** `backend/index.ts` `watchReachability` pings `GET /maintenance`
(`flowform_ping`, 4 s timeout) every 10 s and on focus/online; the server switch says
"Signed in · can't reach the server" while it fails.

**Updates are off** (`update/updater.ts` `UPDATES_ON = false`; the updater and process
plugins, their permissions and `plugins.updater` are removed). The old feed was
joshleong/Foundation's, which would install the 0.3.77 Node-sidecar app. They come back
pointed at Normal-AI-Vibe-Code/Foundation after the migration.

## The M2 checks

- Rust: `cargo test --lib` (`room_tests.rs`: handshake and message order, no plane-v1 or
  epoch, never a `DocUpdate`, the `foundation-v6` echo, refusals 409/403/404/401/426,
  maintenance, backoff with an empty doc on every reconnect, close codes).
- TS: `test/room-frames.test.ts` (frames, the link, a new BoardSync and doc per whole board,
  room states, media sources).
- e2e (`m2-board.spec.ts`, same harness as M1, plus a live-mode server and
  `examples/flowform_peer.rs`, a second client speaking Electron's protocol): the seed room's
  18 kinds all drawn (17 cards, 3 of them "To be implemented", and the canvas_grid frame),
  the picture through a presigned URL, a viewer's change snapping back with the room
  unchanged, a peer in presence, and an Electron edit reaching the board live.
  `local-server.mjs --seed-media` puts a real picture behind the seed's image key (the dev
  seed has none); `--live` sets `FLOWFORM_BOARD_V6_SOURCE=live`; `--data <dir>` keeps rooms
  across restarts.
- Hands-on in the real app: `docs/evidence/2026-12-03_m2-read-only-boards/hands-on/NOTES.md`.

```
cd apps/client/src-tauri
FLOWFORM_SERVER=http://127.0.0.1:18734 cargo run --example flowform_peer -- \
  --as editor@flowform.test --edit "new text"     # or --as viewer… --write, or --hold 60
```

