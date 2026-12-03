# M1 hands-on: the real desktop app against a local flowform-server (2026-12-03)

The real Tauri window (`tauri build --debug --no-bundle`, `VITE_FLOWFORM_SERVER=http://127.0.0.1:18734`),
driven by hand (synthetic mouse and keys), against `e2e/flowform/local-server.mjs` (debug build of
flowform-server `feat/local-dev-server`, seeded, dev sign-in). The token is in the real macOS keychain
(not the e2e harness's in-memory store). Shots show only the app window.

| # | check | result |
|---|---|---|
| 1 | launch: sign-in page aimed at the chosen server | pass |
| 2 | sign-in by email (editor) and by "Connect with Google" (dev): browser opens, `/auth/native/result?status=ok`, keychain entry written, shell appears once the window is in front again | pass |
| 3 | board list (`GET /rooms`): "Dev: every primitive kind"; opening it shows the M1 placeholder (Owner, id, Planned: M2) | pass |
| 4 | sign-out: sign-in page, keychain entry removed | pass |
| 5 | viewer@flowform.test: same room, VIEW ONLY badge, Viewer role | pass (no write path exists until M2) |
| 6 | quit and relaunch: session restored from the keychain (viewer) | pass |
| 7 | server restarted with fresh data, app relaunched: `/auth/me` 401, keychain entry removed, sign-in page | pass |
| 8 | server stopped while signed in: the server panel still says "Signed in", nothing marks it unreachable | finding (no heartbeat in M1) |
| 9 | the updater offers "Foundation 0.3.77": `tauri.conf.json` reads joshleong/Foundation's `latest.json` (the Node-sidecar line); "Update and restart" would replace the M1 app with it | finding (feed choice is a product decision) |

Not testable in M1 (room drawing, editing, live updates from a second client, viewer write refusal,
room-socket reconnect): those arrive with M2's room sync.
