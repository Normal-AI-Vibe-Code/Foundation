/**
 * M1: the signed-in shell against a real local flowform-server (see playwright.config.ts for how
 * the pieces fit). Sign in (dev sign-in, through the app's loopback callback) → the board list is
 * `GET /rooms` → a room opens (since M2: as its read-only board) → the session survives a reload → sign out
 * (`POST /auth/logout`) → a viewer sees their own role → a server that wants a newer app shows the
 * update gate.
 */
import { expect, test, type Page } from "@playwright/test";
import { installDesktop, type Invocation } from "./tauriShim";

const FLOWFORM = process.env.E2E_FLOWFORM!;
const GATED = process.env.E2E_FLOWFORM_GATED!;
const HARNESS = process.env.E2E_HARNESS!;
const ROOM = "Dev: every primitive kind";
// M1's own evidence stays as it was taken; a run now writes beside M2's
const SHOTS = "../../docs/evidence/2026-12-03_m2-read-only-boards/m1-shell";

async function open(page: Page, server: string, log: Invocation[]) {
  await page.addInitScript((s) => {
    try {
      if (!sessionStorage.getItem("ff-e2e-seeded")) {
        localStorage.setItem("foundation-flowform-server", s);
        sessionStorage.setItem("ff-e2e-seeded", "1");
      }
    } catch {
      /* storage blocked: the test fails visibly */
    }
    // back from the system browser the login waits for the window to have focus before it dissolves
    // (Login.tsx); a headless page never gets focus, so it says it has it
    document.hasFocus = () => true;
  }, server);
  await installDesktop(page, HARNESS, log);
  await page.goto("/?rafshim");
}

// each test starts signed out: the harness keeps sessions across pages, as the app's keychain would
test.beforeEach(async () => {
  for (const server of [FLOWFORM, GATED])
    await fetch(`${HARNESS}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd: "flowform_sign_out", args: { server } }) });
});

const called = (log: Invocation[], cmd: string) => log.filter((i) => i.cmd === cmd);

async function openSwitch(page: Page) {
  const panel = page.locator("[data-ff-switch]").first();
  if (!(await panel.isVisible())) await page.locator(".server-switch-pill").first().click();
  await expect(panel).toBeVisible();
  return panel;
}

test("sign in, list rooms, open one, restore the session, sign out", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, FLOWFORM, log);

  // signed out: the login page; Connect runs the loopback sign-in (dev sign-in signs in the editor)
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.getByRole("button", { name: "Open the board list" })).toBeVisible({ timeout: 30_000 });
  expect(called(log, "flowform_sign_in_begin").length).toBe(1);
  expect(called(log, "flowform_sign_in_poll").some((i) => (i.out.ok as { status?: string })?.status === "ok")).toBe(true);
  // the page never sees a token: nothing the backend answered carries one
  expect(JSON.stringify(log)).not.toMatch(/"token"|session_token|Bearer /i);
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/01-signed-in.png` });

  // the board list is GET /rooms
  const rooms = called(log, "flowform_list_rooms").at(-1)?.out.ok as { name: string; role: string }[];
  expect(rooms.map((r) => r.name)).toContain(ROOM);
  await page.getByRole("button", { name: "Open the board list" }).click();
  await page.locator('[data-pane-seg="all"]').click();
  await page.locator(".space-open", { hasText: ROOM }).first().click();
  // M2: the room opens as its board, read-only (m2-board.spec.ts checks what it draws)
  const room = page.locator('[data-room-status="live"]');
  await expect(room).toBeVisible({ timeout: 30_000 });
  await expect(room.locator("[data-room-role]")).toHaveText("Owner");
  await page.screenshot({ path: `${SHOTS}/02-room-board.png` });

  // the shell shows who's signed in (/auth/me)
  const sw = await openSwitch(page);
  await expect(sw.locator("[data-ff-profile]")).toContainText("editor@flowform.test");
  await page.screenshot({ path: `${SHOTS}/03-server-switch.png` });

  // session restore: a reload asks the backend for the kept session, no sign-in
  const begins = called(log, "flowform_sign_in_begin").length;
  await page.reload();
  await expect(page.locator('[data-room-status="live"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Connect with Google")).toHaveCount(0);
  expect(called(log, "flowform_sign_in_begin").length).toBe(begins);
  expect(called(log, "flowform_session").at(-1)?.out.ok).toMatchObject({ email: "editor@flowform.test" });

  // surfaces without a backend are grayed out, labelled, not gone
  await page.goto("/?rafshim#/chat");
  await expect(page.locator("[data-tbi]").first()).toContainText("To be implemented");
  await page.screenshot({ path: `${SHOTS}/04-chat-to-be-implemented.png` });
  await page.goto("/?rafshim");

  // sign out: POST /auth/logout, then the login page
  const sw2 = await openSwitch(page);
  await sw2.locator("[data-ff-signout]").click();
  await expect(page.getByRole("button", { name: "Connect with Google" }).first()).toBeVisible({ timeout: 30_000 });
  expect(called(log, "flowform_sign_out").at(-1)?.out.ok).toMatchObject({ serverConfirmed: true });
  // and the kept session is gone: a restore finds nothing
  expect(called(log, "flowform_session").at(-1)?.out.ok ?? null).toBeNull();
  await page.screenshot({ path: `${SHOTS}/05-signed-out.png` });
});

test("a viewer signs in by email and sees their role", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, FLOWFORM, log);
  await page.getByRole("button", { name: "Use your email" }).click();
  await page.getByLabel("Your name").fill("Viewer");
  await page.getByLabel("Work email").fill("viewer@flowform.test");
  await page.getByRole("button", { name: "Enter Foundation" }).click();
  await expect(page.getByRole("button", { name: "Open the board list" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "Open the board list" }).click();
  await page.locator('[data-pane-seg="all"]').click();
  await page.locator(".space-open", { hasText: ROOM }).first().click();
  await expect(page.locator('[data-room-status="live"] [data-room-role]')).toHaveText("Viewer", { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/06-viewer-room.png` });
  const sw = await openSwitch(page);
  await sw.locator("[data-ff-signout]").click();
  await expect(page.getByRole("button", { name: "Use your email" })).toBeVisible({ timeout: 30_000 });
});

test("a server that wants a newer app shows the update gate", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, GATED, log);
  // /auth/ is exempt from the version gate, so sign-in works; /rooms answers 426
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  const gate = page.locator('[data-gate="updateRequired"]');
  await expect(gate).toBeVisible({ timeout: 30_000 });
  await expect(gate).toContainText("99.0.0");
  expect(called(log, "flowform_list_rooms").some((i) => (i.out.err as { kind?: string })?.kind === "updateRequired")).toBe(true);
  await page.screenshot({ path: `${SHOTS}/07-update-required.png` });
});
