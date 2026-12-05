/**
 * The side menu, notes and docking, 2026-12-04 (Josh), in a real browser against the real server:
 *
 *  - All Grids is the side menu's first list, and a grid's row unfolds to the grids inside it and to its own notes
 *    and sheets, by section; a note opens from there.
 *  - In ChatForm the side menu is a rail of icons; un-collapsed it is the menu, and it folds back.
 *  - A note's name is changed by a double-click on it in its bar.
 *  - A note without its paper has a bar without paper: clear and outlined, each thing on it lit under the pointer.
 *  - ⌘C with the caret in a note (nothing selected) copies the note's card and ⌘V pastes it; the card's menu has
 *    Copy, Cut and Paste.
 *  - Words copied out of one note keep their formatting in another; with Shift they arrive plain.
 *  - A card docks to its section's left or right side, the section's height, from its menu and by carrying it to
 *    the side, where the places it can dock are drawn.
 *
 * Screenshots: docs/evidence/2026-12-04_side-menu-notes-dock/.
 */

import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { CLIENT, frame, settle, waitLive } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-04_side-menu-notes-dock";
const MOD = process.platform === "darwin" ? "Meta" : "Control";

interface Store {
  getState(): {
    notes: Record<string, { id: string; name: string; sectionId: string; float: boolean; side?: string; bare?: boolean; text: string }>;
    sections: Record<string, { id: string; name: string }>;
  };
}
const notes = (p: Page) => p.evaluate(() => Object.values((window as unknown as { __foundation: Store }).__foundation.getState().notes).map((n) => ({ id: n.id, name: n.name, sectionId: n.sectionId, float: n.float, side: n.side ?? null, bare: !!n.bare })));

let ctx: BrowserContext;
let ada: Page;
let grid = "";
let child = "";
const stamp = Date.now().toString(36);
const ids = { plan: "", bare: "", scratch: "" };
let section = "";

const tool = async (board: string, name: string, data: Record<string, unknown>) => {
  const r = await ctx.request.post(`${CLIENT}/api/boards/${board}/tools/${name}`, { data: { ...data, request_id: `e2e-${name}-${Math.random().toString(36).slice(2)}` } });
  expect(r.ok(), `${name}: ${await r.text()}`).toBe(true);
  return ((await r.json()) as { result: Record<string, string> }).result;
};

test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", permissions: ["clipboard-read", "clipboard-write"] });
  const res = await ctx.request.post(`${CLIENT}/auth/dev`, { data: { name: "Ada Dock", email: "ada-dock@normal.dev" } });
  expect(res.ok()).toBe(true);
  await ctx.addInitScript(() => {
    if (!localStorage.getItem("foundation-floor")) localStorage.setItem("foundation-floor", JSON.stringify({ pane: true, tabs: [], tab: null, search: false }));
    if (!localStorage.getItem("foundation-wheel")) localStorage.setItem("foundation-wheel", "pan");
  });
  grid = ((await (await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Rotor ${stamp}` } })).json()) as { id: string }).id;
  child = ((await (await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Bearings ${stamp}` } })).json()) as { id: string }).id;
  expect((await ctx.request.post(`${CLIENT}/api/boards/${child}`, { data: { parent: grid } })).ok()).toBe(true);
  await tool(grid, "add_section", { name: "Design" });
  ids.plan = (await tool(grid, "add_note", { section: "Design", title: "Plan", markdown: "A **bold** start and an _italic_ turn.\n\n- one\n- two" })).id;
  ids.scratch = (await tool(grid, "add_note", { section: "Design", title: "Scratch", markdown: "Scratch" })).id;
  ids.bare = (await tool(grid, "add_note", { section: "Design", title: "Label", markdown: "# Rotor", background: false })).id;
  await tool(grid, "add_table", { section: "Design", name: "Parts", columns: ["Part", "Qty"], rows: [["Stator", "1"], ["Magnet", "24"]] });
  ada = await ctx.newPage();
  await ada.goto(`/?board=${grid}`);
  await waitLive(ada);
  await ada.waitForFunction((n) => Object.keys((window as unknown as { __foundation?: Store }).__foundation?.getState().notes ?? {}).length >= n, 3, { timeout: 20_000 });
  section = (await notes(ada)).find((n) => n.id === ids.plan)!.sectionId;
  await frame(ada, "section", section);
});

test.afterAll(async () => {
  await ctx?.close();
});

test("All Grids is first, and a grid unfolds to its grids, notes and sheets", async () => {
  await expect(ada.locator(".side-pane [data-pane-seg]").first()).toHaveAttribute("data-pane-seg", "all");
  await expect(ada.locator('[data-pane-seg="all"]')).toHaveClass(/is-on/);
  const node = ada.locator(`.side-pane .grid-node:has(> [data-grid-row="${grid}"])`);
  // the grid inside it, and what is on it by section (the open grid's sections start unfolded)
  await expect(node.locator(`[data-grid-row="${child}"]`)).toBeVisible({ timeout: 15_000 });
  const inside = node.locator(`[data-grid-contents="${grid}"]`);
  await expect(inside.locator(".grid-note-where-name")).toHaveText(["Design"], { timeout: 15_000 });
  await expect(inside.locator(`[data-grid-note-row="${ids.plan}"]`)).toContainText("Plan", { timeout: 30_000 });
  await expect(inside.locator("[data-grid-table-row]")).toContainText("Parts");
  await ada.locator(".side-pane").screenshot({ path: `${SHOTS}/01_all-grids-unfolded-night.png` });
  // folded by its caret, it is one row again
  await node.locator(`> [data-grid-row="${grid}"] .grid-caret`).click();
  await expect(inside).toHaveCount(0);
  await expect(node.locator(`[data-grid-row="${child}"]`)).toHaveCount(0);
  await node.locator(`> [data-grid-row="${grid}"] .grid-caret`).click();
  // a note opens full size from its row
  await inside.locator(`[data-grid-note-row="${ids.plan}"] .space-open`).click();
  await expect(ada.locator(".note-page")).toBeVisible();
  await ada.goBack().catch(() => {});
  await ada.goto(`/?board=${grid}`);
  await waitLive(ada);
  await frame(ada, "section", section);
});

test("a note's name is changed by a double-click on its bar", async () => {
  const anchor = ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .frame-anchor`);
  await anchor.hover();
  const title = anchor.locator(".frame-title");
  await expect(title).toHaveText("Scratch");
  await title.dblclick();
  const field = anchor.locator("[data-card-rename]");
  await expect(field).toBeFocused();
  await ada.screenshot({ path: `${SHOTS}/02_note-rename-night.png` });
  await field.fill("Tolerances");
  await field.press("Enter");
  await expect(anchor.locator(".frame-title")).toHaveText("Tolerances");
  expect((await notes(ada)).find((n) => n.id === ids.scratch)!.name).toBe("Tolerances");
  // Escape drops what was typed
  await anchor.hover();
  await anchor.locator(".frame-title").dblclick();
  await anchor.locator("[data-card-rename]").fill("Nope");
  await anchor.locator("[data-card-rename]").press("Escape");
  await expect(anchor.locator(".frame-title")).toHaveText("Tolerances");
});

test("a note without its paper has a clear, outlined bar; what's on it lights under the pointer", async () => {
  const anchor = ada.locator(`.obj-slot[data-obj-id="${ids.bare}"] .frame-anchor`);
  await anchor.locator(".note-rendered").hover();
  const header = anchor.locator(".frame-header");
  await expect(header).toBeVisible();
  await settle(ada, 400);
  const look = await header.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderTopStyle };
  });
  expect(look.bg).toBe("rgba(0, 0, 0, 0)");
  expect(look.border).toBe("dashed");
  await ada.screenshot({ path: `${SHOTS}/03_bare-note-bar-night.png` });
  const btn = header.locator(".note-md-btn");
  expect(await btn.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  await btn.hover();
  expect(await btn.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  await ada.screenshot({ path: `${SHOTS}/04_bare-note-bar-button-hover-night.png` });
});

test("words copied from one note keep their formatting in another; with Shift they arrive plain", async () => {
  const from = ada.locator(`.obj-slot[data-obj-id="${ids.plan}"] .note-rendered`);
  const to = ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .note-rendered`);
  await from.locator("p").first().click();
  // the line's start and end: on a Mac, Home and End scroll the page (⌘← and ⌘→ are the line's)
  await ada.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await ada.keyboard.press(process.platform === "darwin" ? "Meta+Shift+ArrowRight" : "Shift+End");
  await ada.keyboard.press(`${MOD}+C`);
  await to.click();
  await ada.keyboard.press(`${MOD}+A`);
  await ada.keyboard.press(`${MOD}+V`);
  await expect(to.locator("strong")).toHaveText("bold");
  await expect(to.locator("em")).toHaveText("italic");
  await ada.screenshot({ path: `${SHOTS}/05_formatted-paste-night.png` });
  // the same, plain
  await ada.keyboard.press(`${MOD}+A`);
  await ada.keyboard.press(`${MOD}+Shift+V`);
  await expect(to).toContainText("A bold start and an italic turn.");
  await expect(to.locator("strong")).toHaveCount(0);
  // the menu says both
  await to.click({ button: "right" });
  // (a button in the menu's line of clipboard buttons, named on roll-over)
  await expect(ada.getByRole("button", { name: /^Paste without formatting/ })).toBeVisible();
  await ada.screenshot({ path: `${SHOTS}/06_note-menu-paste-night.png` });
  await ada.keyboard.press("Escape");
});

test("⌘C in a note with nothing selected copies its card, ⌘V pastes it; the card's menu has the three", async () => {
  const words = ada.locator(`.obj-slot[data-obj-id="${ids.bare}"] .note-rendered`);
  await words.click();
  await ada.keyboard.press("End");
  const before = (await notes(ada)).length;
  await ada.keyboard.press(`${MOD}+C`);
  await expect(ada.locator(".toast, [data-toast]").first()).toContainText(/Copied/);
  await ada.keyboard.press(`${MOD}+V`);
  await expect.poll(async () => (await notes(ada)).length).toBe(before + 1);
  const made = (await notes(ada)).filter((n) => n.name === "Label");
  expect(made.length).toBe(2);
  // the note the caret was in didn't have the marker typed into it
  await expect(words).not.toContainText("foundation-cards");
  // the card's menu
  await ada.locator(`.obj-slot[data-obj-id="${ids.plan}"] .frame-anchor`).hover();
  await ada.locator(`.obj-slot[data-obj-id="${ids.plan}"] .frame-header .grip`).click({ button: "right" });
  await expect(ada.getByRole("button", { name: /Copy this note/ })).toBeVisible();
  await expect(ada.getByRole("button", { name: /Cut this note/ })).toBeVisible();
  await expect(ada.getByRole("button", { name: /Paste a copied card here/ })).toBeVisible();
  await expect(ada.getByRole("button", { name: /Dock to the section's left side/ })).toBeVisible();
  await ada.screenshot({ path: `${SHOTS}/07_card-menu-night.png` });
  // take the copy away again
  await ada.keyboard.press("Escape");
});

test("a card docks to a side of its section: from the menu, and carried there with the places drawn", async () => {
  // from the menu: the section's right side
  await ada.locator(`.obj-slot[data-obj-id="${ids.plan}"] .frame-anchor`).hover();
  await ada.locator(`.obj-slot[data-obj-id="${ids.plan}"] .frame-header .grip`).click({ button: "right" });
  await ada.getByRole("button", { name: /Dock to the section's right side/ }).click();
  await settle(ada, 900);
  const body = (await ada.locator(`.section-card[data-section-id="${section}"] .section-body`).boundingBox())!;
  const slot = ada.locator(`.obj-slot[data-obj-id="${ids.plan}"]`);
  await expect(slot).toHaveAttribute("data-side", "right");
  const card = (await slot.locator(".frame-card").boundingBox())!;
  // at the section's right edge, and most of its height
  expect(body.x + body.width - (card.x + card.width)).toBeLessThan(60);
  expect(card.height).toBeGreaterThan(body.height * 0.6);
  expect((await notes(ada)).find((n) => n.id === ids.plan)).toMatchObject({ side: "right", float: false });
  await ada.screenshot({ path: `${SHOTS}/08_docked-right-night.png` });

  // carried: another note picked up by its bar and taken to the left edge, the places it can dock drawn
  const anchor = ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .frame-anchor`);
  await anchor.hover();
  // the bar unfolds upward out of the card: it takes the pointer once it has
  await settle(ada, 500);
  const grip = (await anchor.locator(".frame-header .grip").boundingBox())!;
  await ada.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await ada.mouse.down();
  await ada.mouse.move(grip.x + 40, grip.y + 60, { steps: 6 });
  await expect(ada.locator(".dock-guide.is-left")).toBeVisible();
  await expect(ada.locator(".dock-guide.is-right")).toBeVisible();
  await ada.mouse.move(body.x + 30, body.y + body.height / 2, { steps: 12 });
  await expect(ada.locator(".dock-guide.is-left")).toHaveClass(/is-over/);
  await ada.screenshot({ path: `${SHOTS}/09_carrying-to-the-left-guides-night.png` });
  await ada.mouse.up();
  await settle(ada, 900);
  await expect(ada.locator(".dock-guide")).toHaveCount(0);
  expect((await notes(ada)).find((n) => n.id === ids.scratch)).toMatchObject({ side: "left", float: false });
  const left = (await ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .frame-card`).boundingBox())!;
  expect(left.x - body.x).toBeLessThan(60);
  // from the section's top, most of its height
  expect(left.y - body.y).toBeLessThan(60);
  expect(left.height).toBeGreaterThan(body.height * 0.6);
  await ada.screenshot({ path: `${SHOTS}/10_docked-both-sides-night.png` });

  // back into the flow from its menu
  await ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .frame-anchor`).hover();
  await ada.locator(`.obj-slot[data-obj-id="${ids.scratch}"] .frame-header .grip`).click({ button: "right" });
  await ada.getByRole("button", { name: /Dock into the flow/ }).click();
  await expect.poll(async () => (await notes(ada)).find((n) => n.id === ids.scratch)!.side).toBeNull();
});

test("in ChatForm the side menu is a rail of icons, and un-collapses", async () => {
  await ada.goto("/#/chat/chat");
  const rail = ada.locator("[data-side-rail]");
  await expect(rail).toBeVisible({ timeout: 20_000 });
  expect((await rail.boundingBox())!.width).toBeLessThan(60);
  await expect(rail.locator("[data-rail-view]")).toHaveCount(5);
  await settle(ada, 600);
  await ada.screenshot({ path: `${SHOTS}/11_chatform-rail-night.png` });
  // ChatForm starts at the rail's edge
  expect((await ada.locator(".chatform").boundingBox())!.x).toBeLessThan(60);
  await rail.locator("[data-rail-open]").click();
  await expect(ada.locator('.side-pane [data-pane-seg="all"]')).toBeVisible();
  await expect(rail).toHaveCount(0);
  await settle(ada, 600);
  await ada.screenshot({ path: `${SHOTS}/12_chatform-menu-open-night.png` });
  await ada.locator("[data-rail-fold]").click();
  await expect(ada.locator("[data-side-rail]")).toBeVisible();
  // a list's icon opens the menu on that list
  await ada.locator('[data-rail-view="notes"]').click();
  await expect(ada.locator('[data-pane-seg="notes"]')).toHaveClass(/is-on/);
  await ada.locator("[data-rail-fold]").click();
  // on a grid the menu is the menu
  await ada.goto(`/?board=${grid}`);
  await waitLive(ada);
  await expect(ada.locator("[data-side-rail]")).toHaveCount(0);
  await expect(ada.locator('.side-pane [data-pane-seg="all"]')).toBeVisible();
});
