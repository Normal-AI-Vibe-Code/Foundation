# Desktop notifications in the desktop app (2026-12-03)

A check copy of the desktop app (`tauri build --no-bundle`, identifier `co.normallab.foundation-probe`,
port 31450, beside the installed app, which was untouched), its WebView2 read over a debug port with Playwright
(`connectOverCDP`), a real press through CDP input calling `Notification.requestPermission()`.

| build | profile | `Notification.permission` at launch | after the press | a notification |
|---|---|---|---|---|
| main as it was | fresh | `default` | `denied` at once, no prompt | — |
| main as it was | relaunched | `denied` (saved in the profile) | `denied` | — |
| with `on_permission_request` | fresh | `default` | `granted` | `show` fired (a Windows notification) |
| with the fix | carrying a saved refusal from the old build | `default` (the refusal forgotten at launch) | `granted` | `show` fired |
| with the fix | relaunched after an allow | `granted` (kept) | — | — |

Not checked: pressing the Windows notification itself (no desktop automation here), and the Mac.
