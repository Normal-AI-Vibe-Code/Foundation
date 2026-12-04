# The flowform-server transport (M0-D spike)

Tracking: Normal-Flowform/flowform-monorepo#470 (epic #465). The Tauri app's Rust side
signs in to **flowform-server** and syncs a room over flowform's bincode protocol. Josh's
Node server is untouched and still what the app uses; this runs beside it.

flowform-server sends no CORS headers, so **the webview never talks to it**: every HTTP
request and the room WebSocket go from Rust (`reqwest`, `tokio-tungstenite`). The session
token stays in Rust; the webview gets room events, including the raw Yjs update bytes.

## Code

`apps/client/src-tauri/src/flowform/`

| file | what |
|---|---|
| `auth.rs` | Loopback sign-in: listen on `127.0.0.1:<random>`, open `{server}/auth/google/start?cb=http://127.0.0.1:<port>/done/<nonce>[&login_hint=]`, take `session_token` only from a GET to that exact path (anything else 404s), answer 302 to `/auth/native/result?status=ok\|failed`. 120 s timeout. |
| `http.rs` | REST client: `x-flowform-client-version` on every request; 426 → update required (`x-flowform-min-client-version`), 503 + `x-flowform-maintenance: 1` → maintenance, 401 → session rejected, 403/404 → room unavailable. `layout-epoch`, `GET /maintenance`. |
| `room.rs` | One room socket: epoch → lease headers (`plane-v1`, epoch, `frame-lattice-v1`) → `GET /ws/:room` with bearer and version → `Hello`, `DocSyncRequest` → `Welcome` → `DocSyncResponse` applied to a yrs `Doc` → live `DocUpdate`/peer events. Ping every 20 s, 60 s activity timeout. Reconnect with backoff (0, 1, 2, 4 … 30 s, reset after 10 s up), state-vector resync, full-state replay for writers. Close 4503 / 503 park and poll `/maintenance`; 1008 / 426, 401, 403/404 end. |
| `backoff.rs` | Reconnect pacing (port of the desktop's `backoff.ts`). |
| `summary.rs` | Root names and counts of a doc, client-id width of an update; never values. |
| `commands.rs` | Tauri commands `flowform_sign_in`, `flowform_open_room` (read-only, streams events on a `Channel`), `flowform_close_room`. |

Webview side: `apps/client/src/flowform/roomBridge.ts` (applies the channel's updates with
`Y.applyUpdateV2`), `yjsSummary.ts` (the TS twin of `summary.rs`). Nothing imports the
bridge yet.

The protocol is `flowform-protocol` by **path** from a local flowform-server checkout
(`Cargo.toml`, marked SPIKE-ONLY). That path exists only on the spike machine: the desktop
release workflow cannot build this branch until it is a git or registry dependency.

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

## What M1 should change

- Depend on `flowform-protocol` by git (or a registry), not a local path.
- TLS for `wss://`: enable a rustls feature on `tokio-tungstenite` (reqwest already shares
  the updater's rustls + ring).
- Stream update bytes over a raw `InvokeResponseBody` channel instead of JSON number arrays.
- Keep the session token in the OS keychain (it lives in memory only here) and add sign-out.
- Writers: send local edits from the webview's `Y.Doc` (v2) through a command, queue them
  until synced, and port the desktop's replay guard (read-only after two refused replays)
  and outbound gate; presence (`PresenceUpdate`) and `/media/*` with the bearer.
- Surface 426 / maintenance / signed-out states in the UI; pin yrs to the server's exact
  version.
