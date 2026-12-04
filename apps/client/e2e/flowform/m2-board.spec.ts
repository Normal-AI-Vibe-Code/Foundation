/**
 * M2: rooms as read-only Foundation boards, against real local flowform-servers (see
 * playwright.config.ts for how the pieces fit: the app's real Rust backend behind the page, every
 * request and the room socket from Rust).
 *
 * - The seed room (`dev-every-kind`, 18 Flowform kinds) opens as its board and every kind is
 *   drawn: 17 cards (the three the app can't draw yet, floor plan, camera feed and board jump, as
 *   grayed-out "To be implemented" notes) and the canvas_grid as a section. Its picture comes
 *   through a presigned URL.
 * - The viewer: the board is read-only, a drag snaps back, the board is unchanged.
 * - A second client (Electron's protocol) shows in presence; in live mode its edit reaches the
 *   board.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { installDesktop, type Invocation } from "./tauriShim";

const FLOWFORM = process.env.E2E_FLOWFORM!;
const LIVE = process.env.E2E_FLOWFORM_LIVE!;
const HARNESS = process.env.E2E_HARNESS!;
const ROOM = "Dev: every primitive kind";
const SHOTS = "../../docs/evidence/2026-12-03_m2-read-only-boards/e2e";

/** the seed's 18 Flowform kinds (flowform-server `dev_local/seed.rs`) */
const KINDS = ["text", "image", "video", "video_note", "grid", "table", "todo", "directive", "floor_plan", "file_reference", "model_3d", "model_3d_v2", "camera_feed", "map", "iframe", "link_card", "board_jump", "canvas_grid"];
/** kinds no client draws yet: grayed-out "To be implemented" notes */
const PLACEHOLDERS = ["floor_plan", "camera_feed", "board_jump"];

test.beforeEach(async () => {
  for (const server of [FLOWFORM, LIVE])
    await fetch(`${HARNESS}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd: "flowform_sign_out", args: { server } }) });
});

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
    document.hasFocus = () => true;
  }, server);
  await installDesktop(page, HARNESS, log);
  await page.goto("/?rafshim");
}

async function signIn(page: Page, email: string | null) {
  if (email) {
    await page.getByRole("button", { name: "Use your email" }).click();
    await page.getByLabel("Your name").fill(email.split("@")[0]);
    await page.getByLabel("Work email").fill(email);
    await page.getByRole("button", { name: "Enter Foundation" }).click();
  } else await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.getByRole("button", { name: "Open the board list" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 15_000 });
}

async function openRoom(page: Page) {
  await page.getByRole("button", { name: "Open the board list" }).click();
  await page.locator('[data-pane-seg="all"]').click();
  await page.locator(".space-open", { hasText: ROOM }).first().click();
  await expect(page.locator('[data-room-status="live"]')).toBeVisible({ timeout: 30_000 });
}

/** what the board the page holds says (the dev hook on the live sync) */
async function boardOf(page: Page) {
  return page.evaluate(() => {
    const b = (window as unknown as { __foundationBoard: () => { doc: import("yjs").Doc; isReadOnly: boolean } | null }).__foundationBoard();
    if (!b) return null;
    const objects = [...b.doc.getMap<Record<string, unknown>>("objects").values()].map((o) => ({
      id: String(o.id),
      kind: String(o.kind),
      flowform: ((o.flowform as { kind?: string } | undefined)?.kind ?? null) as string | null,
      placeholder: ((o.placeholder as { kind?: string } | undefined)?.kind ?? null) as string | null,
      src: (typeof o.src === "string" ? o.src : null) as string | null,
      name: String(o.name ?? ""),
    }));
    const sections = [...b.doc.getMap<Record<string, unknown>>("sections").values()].map((s) => ({ id: String(s.id), name: String(s.name), frame: !!s.frame, parent: (s.parent as string | undefined) ?? null }));
    return { schema: b.doc.getMap("meta").get("schema"), objects, sections, readOnly: b.isReadOnly };
  });
}

test("the seed room opens as its board: all 18 kinds are drawn, placeholders included", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, FLOWFORM, log);
  await signIn(page, null);
  await openRoom(page);
  await expect(page.locator('[data-room-status="live"] [data-room-role]')).toHaveText("Owner");

  const board = (await boardOf(page))!;
  expect(board.schema).toBe(7);
  expect(board.readOnly).toBe(true);

  // every Flowform kind is on the board: 17 as cards, canvas_grid as a Frame section
  const kinds = new Set(board.objects.map((o) => o.flowform));
  if (board.sections.some((s) => s.frame)) kinds.add("canvas_grid");
  expect([...kinds].sort()).toEqual([...KINDS].sort());
  expect(board.objects).toHaveLength(17);

  // and each is drawn: a card for every object…
  for (const o of board.objects) await expect(page.locator(`.obj-slot[data-obj-id="${o.id}"]`), `${o.flowform} (${o.id})`).toHaveCount(1);
  // …the frame as its section
  const frame = board.sections.find((s) => s.frame)!;
  await expect(page.locator(`[data-section-id="${frame.id}"]`)).toHaveCount(1);
  // the three no client draws yet are grayed-out notes that say so
  const tbi = page.locator(".note-card.is-tbi");
  await expect(tbi).toHaveCount(PLACEHOLDERS.length);
  for (const kind of PLACEHOLDERS) {
    const card = board.objects.find((o) => o.placeholder === kind)!;
    const slot = page.locator(`.obj-slot[data-obj-id="${card.id}"]`);
    await expect(slot.locator(`[data-tbi-kind="${kind}"]`)).toHaveCount(1);
    await expect(slot).toContainText("To be implemented");
  }

  // media: the picture's flowform-media key becomes a presigned address the page loads
  const image = board.objects.find((o) => o.flowform === "image")!;
  expect(image.src).toMatch(/^flowform-media:/);
  await page.evaluate((id) => document.querySelector(`.obj-slot[data-obj-id="${id}"]`)?.scrollIntoView(), image.id);
  const img = page.locator(`.obj-slot[data-obj-id="${image.id}"] img`).first();
  await expect(img).toHaveAttribute("src", /\/dev\/local-s3\/.+X-Amz-Signature=/, { timeout: 20_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { timeout: 20_000 }).toBe(640);
  const asked = log.filter((i) => i.cmd === "flowform_media_url");
  expect(asked.some((i) => i.args.key === image.src!.slice("flowform-media:".length) && (i.out.ok as { url?: string })?.url)).toBe(true);
  // file panels ask for their file through the room's asset route
  const file = board.objects.find((o) => o.flowform === "file_reference")!;
  await page.evaluate((id) => document.querySelector(`.obj-slot[data-obj-id="${id}"]`)?.scrollIntoView(), file.id);
  await expect.poll(() => log.some((i) => i.cmd === "flowform_asset_url" && i.args.room === "dev-every-kind" && i.args.role === "source"), { timeout: 20_000 }).toBe(true);
  // the page never holds the session
  expect(JSON.stringify(log)).not.toMatch(/session_token|Bearer /i);

  // the whole board, framed
  await page.keyboard.press("Escape");
  await page.locator(".grid-viewport, .viewport").first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  await page.keyboard.press("Shift+1").catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-editor-seed-room.png` });
  await page.locator(`.obj-slot[data-obj-id="${board.objects.find((o) => o.placeholder === "floor_plan")!.id}"]`).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/02-placeholders.png` });
});

test("a viewer reads the board; a change snaps back and the board is unchanged", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, FLOWFORM, log);
  await signIn(page, "viewer@flowform.test");
  await openRoom(page);
  await expect(page.locator('[data-room-status="live"] [data-room-role]')).toHaveText("Viewer");
  const before = (await boardOf(page))!;
  const note = before.objects.find((o) => o.flowform === "text")!;
  const slot = page.locator(`.obj-slot[data-obj-id="${note.id}"]`);
  await slot.scrollIntoViewIfNeeded();
  // try to change the card: float it out of its section (and carry it by its bar)
  const card = slot.locator(".frame-card").first();
  await card.hover();
  const float = slot.locator(".float-btn").first();
  const was = await float.getAttribute("aria-label");
  await float.dispatchEvent("click");
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + 120, { steps: 8 });
  await page.mouse.up();
  // it snaps back
  await expect(slot.locator(".float-btn").first()).toHaveAttribute("aria-label", was!);
  await expect(page.locator(".toast", { hasText: "Read-only for now" })).toBeVisible({ timeout: 5_000 });
  await page.screenshot({ path: `${SHOTS}/03-viewer-read-only.png` });
  const after = (await boardOf(page))!;
  expect(after.objects).toEqual(before.objects);
  // no command that could write exists: only reads went to the Rust side
  // (ChatForm's own calls, `flowform_chat_*`, load beside the board since messages landed; they are checked in messages.spec.ts)
  const cmds = new Set(log.map((i) => i.cmd).filter((c) => c.startsWith("flowform_") && !c.startsWith("flowform_chat_")));
  for (const c of cmds) expect(["flowform_session", "flowform_list_rooms", "flowform_sign_in_begin", "flowform_sign_in_poll", "flowform_sign_out", "flowform_open_room", "flowform_close_room", "flowform_media_url", "flowform_asset_url", "flowform_ping"]).toContain(c);
});

/** the second client: `examples/flowform_peer.rs`, Electron's protocol, built by the config */
function peer(server: string, args: string[]) {
  const bin = fileURLToPath(new URL("../../src-tauri/target/debug/examples/flowform_peer", import.meta.url));
  const child = spawn(bin, args, { env: { ...process.env, FLOWFORM_SERVER: server } });
  let out = "";
  child.stdout.on("data", (d) => (out += String(d)));
  child.stderr.on("data", (d) => (out += String(d)));
  child.on("error", (e) => (out += `spawn failed: ${e.message}`));
  const done = new Promise<string>((ok) => child.on("exit", () => ok(out)));
  return { child, done, out: () => out };
}

test("live: a second client's presence and its edit reach the board", async ({ page }) => {
  const log: Invocation[] = [];
  await open(page, LIVE, log);
  await signIn(page, null);
  await openRoom(page);
  const board = (await boardOf(page))!;
  const text = board.objects.find((o) => o.flowform === "text")!;

  // a peer joins and stays: the presence stack shows them, by the name the server gives them (their
  // account), not the one their client asked for
  const stay = peer(LIVE, ["--as", "viewer@flowform.test", "--name", "Electron Vera", "--hold", "40"]);
  const avatar = page.locator('.presence-avatar[title="viewer@flowform.test"]');
  await expect(avatar, "the peer said: " + stay.out()).toBeVisible({ timeout: 40_000 }).catch(async (e) => {
    const seen = await page.evaluate(() => (window as unknown as { __foundationBoard: () => { peers: () => unknown[] } }).__foundationBoard()?.peers());
    throw new Error(`${(e as Error).message}\npeer output: ${stay.out()}\nboard peers: ${JSON.stringify(seen)}`);
  });

  // the editor's Electron edits the text card: the board shows it
  const words = `Edited in Electron at ${Date.now()}`;
  const edit = peer(LIVE, ["--as", "editor@flowform.test", "--name", "Electron Ed", "--edit", words]);
  const slot = page.locator(`.obj-slot[data-obj-id="${text.id}"]`);
  await slot.scrollIntoViewIfNeeded();
  await expect(slot).toContainText(words, { timeout: 40_000 });
  expect(await edit.done).toMatch(/RESULT edit_landed=true/);
  await page.screenshot({ path: `${SHOTS}/04-live-edit-and-presence.png` });

  stay.child.kill();
  await expect(avatar).toHaveCount(0, { timeout: 20_000 });
});
