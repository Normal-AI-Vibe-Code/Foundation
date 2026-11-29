# HyperForm's projects on Today (plan: hyperform-projects), 2026-11-29

Checked in the in-app browser (Chromium) against the dev build on its own fresh data (server 14411, client 15431),
with `HYPERFORM_URL` pointed at a **stand-in HyperForm** on 127.0.0.1:15460. The stand-in serves OAuth
(well-known, register, an approval page with Read only / Full access, token, revoke) and MCP, and answers
`list_projects`, `list_environments` (inside HyperForm's untrusted envelope) and `list_deployments` the way
HyperForm's published tool source shapes them. **The real HyperForm was not used**: nobody approved Foundation
there yet.

What was done, in order:

1. Signed in as an admin (dev login). Today's apps ended "Connect HyperForm to list your projects here, with
   their deploys."
2. Pressed Connect HyperForm. The pane blocks pop-ups from automated clicks, which showed that a blocked pop-up
   fell through to the desktop app's opener. Fixed: it now says the pop-up was blocked. The approval address
   came from `POST /api/hyperform/link` instead (scope `read`, PKCE S256, `resource` = the MCP address, redirect
   `http://localhost:14411/auth/hyperform/link/callback`) and was opened in a second tab.
3. On the stand-in's page: Read only, Allow. Landed on "✓ HyperForm is connected".
4. Today, reloaded: it read HyperForm by itself (the last read was missing). Rows: PartForm "deployed 2h ago",
   DeployForm "deployed 51m ago", FactoryForm "deployed 4 days ago", Form Gantt "last deploy failed yesterday"
   (bad tone), and **Metal Quotes**, a project the hand-kept list doesn't name, joined as "On HyperForm ·
   building". `form-figma`'s `javascript:` address was left out. The line under the apps read
   "6 projects on 127.0.0.1:15460, read just now · Read again".
   (`02`, `03`: Today is the room theme in both day and night.)
5. The stand-in's log: one `list_projects`, then `list_environments` and `list_deployments` for each project.
   Nothing else was called, and later reloads within five minutes didn't read again.
6. Settings → Services: "HyperForm · your projects · Read-only. 6 projects …" with Disconnect (`04` night, `05` day).
   Disconnect: the stand-in logged both tokens revoked (`hfmr_4`, `hfm_4`), and the row went back to
   "Not connected for you · Connect HyperForm".
7. `#/design`, Today: the unconnected line under Apps, and "Apps · HyperForm linked" with live, failed and
   building rows (`01` day and night).

Tests: `apps/server/test/hyperform.test.ts` (9) and `apps/client/test/today-hyperform.test.ts` (3).
