/**
 * The flowform-server end-to-end checks (M1 sign-in → board list → sign-out, M2 read-only boards)
 * against real, local flowform-servers.
 *
 * A Tauri window can't be driven by Playwright on macOS (WKWebView has no automation port), so the
 * check drives the same frontend in Chromium and puts the app's **real Rust backend** behind it:
 *  - `flowform-server` (local-server.mjs, a debug build of `feat/m2-v6-rooms`): a throwaway local
 *    server, seeded (its room migrated to a Foundation board, a real picture behind its image card);
 *    a second one whose minimum client version is 99.0.0, for the update-required gate; and a third
 *    in live mode, where an Electron-protocol edit reaches the board;
 *  - `flowform_peer` (an example): the second client, speaking Electron's protocol;
 *  - the harness (`cargo run --example flowform_harness`): `flowform::service`, the code behind the
 *    Tauri commands, over a local HTTP door;
 *  - the client on Vite; `tauriShim.ts` gives the page `__TAURI_INTERNALS__` and forwards each
 *    command to the harness.
 * Every request to flowform-server goes from Rust, as in the app; the page never holds the token.
 *
 *   FLOWFORM_SERVER_BIN=<flowform-server checkout>/target/debug/flowform-server \
 *     npx playwright test -c e2e/flowform/playwright.config.ts      (from apps/client)
 */
import { defineConfig } from "@playwright/test";

const FLOWFORM_PORT = process.env.E2E_FLOWFORM_PORT ?? "18734";
const FLOWFORM_GATED_PORT = process.env.E2E_FLOWFORM_GATED_PORT ?? "18736";
const FLOWFORM_LIVE_PORT = process.env.E2E_FLOWFORM_LIVE_PORT ?? "18737";
const HARNESS_PORT = process.env.E2E_HARNESS_PORT ?? "18735";
const CLIENT_PORT = process.env.E2E_FF_CLIENT_PORT ?? "1460";

process.env.E2E_FLOWFORM = `http://127.0.0.1:${FLOWFORM_PORT}`;
process.env.E2E_FLOWFORM_GATED = `http://127.0.0.1:${FLOWFORM_GATED_PORT}`;
process.env.E2E_FLOWFORM_LIVE = `http://127.0.0.1:${FLOWFORM_LIVE_PORT}`;
process.env.E2E_HARNESS = `http://127.0.0.1:${HARNESS_PORT}`;

export default defineConfig({
  testDir: ".",
  outputDir: "../../../../docs/evidence/e2e-results-flowform",
  timeout: 120_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    actionTimeout: 15_000,
  },
  webServer: [
    {
      command: `node local-server.mjs --port ${FLOWFORM_PORT} --seed-media`,
      cwd: ".",
      // a second person for the messages checks (dev sign-in for anyone @flowform.test)
      env: { FLOWFORM_ALLOWLIST_SEED: "@flowform.test" },
      url: `http://127.0.0.1:${FLOWFORM_PORT}/maintenance`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      command: `node local-server.mjs --port ${FLOWFORM_GATED_PORT} --min-client 99.0.0`,
      cwd: ".",
      url: `http://127.0.0.1:${FLOWFORM_GATED_PORT}/maintenance`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // live mode: rooms converted on the fly, so an Electron-protocol edit reaches the board (m2-board.spec.ts)
      command: `node local-server.mjs --port ${FLOWFORM_LIVE_PORT} --live`,
      cwd: ".",
      url: `http://127.0.0.1:${FLOWFORM_LIVE_PORT}/maintenance`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // the second client: a Flowform-protocol peer, as Electron speaks it (built before the tests start)
      command: "cargo build --quiet --example flowform_peer && echo built && sleep 100000",
      cwd: "../../src-tauri",
      wait: { stdout: /built/ },
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: "cargo run --quiet --example flowform_harness",
      cwd: "../../src-tauri",
      env: { FLOWFORM_HARNESS_PORT: HARNESS_PORT },
      url: `http://127.0.0.1:${HARNESS_PORT}/health`,
      reuseExistingServer: false,
      timeout: 600_000,
    },
    {
      command: `npx vite --port ${CLIENT_PORT} --strictPort`,
      cwd: "../..",
      url: `http://localhost:${CLIENT_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
