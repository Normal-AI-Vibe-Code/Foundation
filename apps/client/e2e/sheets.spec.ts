/**
 * Tables in the side menu, and a table full size as a spreadsheet (2026-12-03, Josh: "a table view of the
 * spreadsheets that are in a grid and a section as well, like the notes feature that we have now, and build out
 * a fully fleshed out spreadsheet app, that has formulas and references that are identified to the table but
 * also can reference other tables and objects within the Foundation Grid"). In a real browser, on its own server:
 *
 *  1. the side menu's Tables lists the grid's tables under their sections; a row opens the table full size,
 *     over its grid, with the path back
 *  2. the sheet: a formula typed in the bar with the function list helping, a reference written by pressing a
 *     cell and by dragging over several, what the cell reads outlined in the sheet and named beside it
 *  3. a name pressed in "Names a formula can use" writes a reference to another table's column, a note and a
 *     card's port; the value follows the port
 *  4. many cells: a drag selects and totals them, copy and paste move a formula's references, ⌘D fills down,
 *     Enter on the last row adds one
 *  5. the foot's tabs go to the grid's other tables; the table's card has the same door; a second person sees
 *     the edits (the same cells as the card)
 */

import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CLIENT, person, settle } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-03_channels-sheets";
const MOD = process.platform === "darwin" ? "Meta" : "Control";

let ada: Page;
let ctx: BrowserContext;
let kai: Page;
let board = "";
const ids: Record<string, string> = {};

const tool = async <T = unknown>(name: string, data: object): Promise<T> => {
  const r = await ctx.request.post(`${CLIENT}/api/boards/${board}/tools/${name}`, { data: { request_id: `${name}-${Math.random()}`, ...data } });
  if (!r.ok()) throw new Error(`${name}: ${r.status()} ${await r.text()}`);
  return ((await r.json()) as { result: T }).result;
};
const cell = (p: Page, ref: string) => p.locator(`.sheet-page [data-cell="${ref}"]`);
const bar = (p: Page) => p.locator("[data-sheet-bar]");
/** type into the formula bar of the cell that's selected, and commit */
async function type(p: Page, ref: string, text: string) {
  await cell(p, ref).click();
  await bar(p).click();
  await bar(p).fill(text);
  await bar(p).press("Enter");
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  const a = await person(browser, "Ada Test", "ada@normal.dev");
  ctx = a.context;
  const made = await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Sheets ${Date.now().toString(36)}` } });
  board = ((await made.json()) as { id: string }).id;
  await tool("add_section", { name: "Inventory" });
  await tool("add_section", { name: "Report" });
  ids.parts = (
    await tool<{ id: string }>("add_table", {
      section: "Inventory",
      name: "Parts",
      columns: ["Part", "Qty", "Unit cost", "Status"],
      rows: [
        ["Bracket", 4, 2.5, "done"],
        ["Hinge", 10, 1.2, "open"],
        ["Panel", 2, 40, "open"],
      ],
    })
  ).id;
  ids.note = (await tool<{ id: string }>("add_note", { section: "Inventory", title: "Target", markdown: "25" })).id;
  ids.feed = (await tool<{ id: string }>("add_panel", { section: "Inventory", panel: "app", name: "Feed", text: "emits orders", ports: [{ name: "orders", dir: "out", type: "json" }] })).id;
  await tool("send_to_port", { panel: ids.feed, port: "orders", value: { lines: [{ part: "Hinge", qty: 6 }, { part: "Panel", qty: 1 }] } });
  ids.summary = (await tool<{ id: string }>("add_table", { section: "Report", name: "Summary", columns: ["What", "Value", "Note"], rows: [["On hand", ""], ["Worth", ""], ["Target", ""], ["On order", ""]] })).id;
  // the side menu open on Tables, a tall window
  await ctx.addInitScript(() => localStorage.setItem("foundation-floor", JSON.stringify({ pane: true, tabs: [], tab: null, search: false, spacesView: "tables" })));
  ada = await ctx.newPage();
  await ada.setViewportSize({ width: 1600, height: 960 });
  await ada.goto(`/?board=${encodeURIComponent(board)}`);
  await ada.waitForFunction(() => document.querySelectorAll(".table-card").length >= 2, undefined, { timeout: 30_000 });
  // a second person on the same grid, looking at the cards
  const k = await person(browser, "Kai Test", "kai@normal.dev", board);
  kai = k.page;
});

test("the side menu's Tables lists the grid's tables by section, and a row opens the table full size", async () => {
  await expect(ada.locator('[data-pane-seg="tables"]')).toHaveClass(/is-on/);
  const node = ada.locator(`.side-pane [data-tables-grid="${board}"]`);
  await expect(node.locator(`[data-grid-table-row="${ids.parts}"]`)).toBeVisible({ timeout: 15_000 });
  await expect(node.locator(".grid-note-where-name")).toHaveText(["Inventory", "Report"]);
  await expect(node.locator(`[data-grid-table-row="${ids.summary}"]`)).toContainText("Summary");
  await ada.locator(".side-pane").screenshot({ path: `${SHOTS}/05_side-menu-tables-night.png` });

  await node.locator(`[data-grid-table-row="${ids.summary}"] .space-open`).click();
  const page = ada.locator(`.sheet-page[data-sheet="${ids.summary}"]`);
  await expect(page).toBeVisible();
  await expect(page.locator(".note-page-crumb")).toHaveText([/^Sheets /, "Report"]);
  await expect(page.locator(".sheet-title")).toHaveValue("Summary");
  await expect(cell(ada, "A2")).toHaveText("On hand");
  // the foot names the grid's tables under their sections, this one marked
  await expect(page.locator(".sheet-tab")).toHaveText(["Parts", "Summary"]);
  await expect(page.locator(".sheet-tab.is-on")).toHaveText("Summary");
});

test("a formula in the bar: the function list helps, a press and a drag write references, and what it reads is shown", async () => {
  // typing a function's first letters offers it; Tab takes it; inside it, how it is called
  await cell(ada, "C2").click();
  await ada.keyboard.type("=su");
  await expect(ada.locator(".sheet-suggest b").first()).toHaveText("SUM");
  await ada.keyboard.press("Tab");
  await expect(ada.locator("[data-sheet-editor]")).toHaveValue("=SUM(");
  await expect(ada.locator(".sheet-signature")).toContainText("SUM(values…)");
  await expect(ada.locator(".sheet-point")).toBeVisible();
  // a drag over cells writes the range into the formula
  const from = (await cell(ada, "A3").boundingBox())!;
  const to = (await cell(ada, "A5").boundingBox())!;
  await ada.mouse.move(from.x + 20, from.y + 10);
  await ada.mouse.down();
  await ada.mouse.move(to.x + 20, to.y + 10, { steps: 4 });
  await ada.mouse.up();
  await expect(ada.locator("[data-sheet-editor]")).toHaveValue("=SUM(A3:A5");
  await ada.keyboard.press("Escape");
  await expect(cell(ada, "C2")).toHaveText("");

  // columns of another table by their headers, typed
  await type(ada, "B2", "=SUM(Parts!Qty)");
  await expect(cell(ada, "B2")).toHaveText("16");
  await type(ada, "B3", "=SUMPRODUCT(Parts!Qty, Parts![Unit cost])");
  await expect(cell(ada, "B3")).toHaveText("102");
  // a reference in this sheet is outlined, and named beside it; pressing its name selects it
  await type(ada, "C3", "=B3/B2");
  await cell(ada, "C3").click();
  await expect(ada.locator(".sheet-reads")).toHaveCount(2);
  await expect(ada.locator(".sheet-side .sheet-chip.is-reads")).toHaveText(["Summary!B3", "Summary!B2"]);
  await ada.locator(".sheet-side .sheet-chip.is-reads").first().click();
  await expect(ada.locator(".sheet-name-box")).toHaveText("B3");
  // a wrong name says what's wrong, in words
  await type(ada, "C4", "=SUM(Parts!Weight)");
  await cell(ada, "C4").click();
  await expect(cell(ada, "C4")).toHaveText("#REF");
  await expect(ada.locator(".sheet-status .is-err")).toContainText("isn't there");
  await ada.keyboard.press("Delete");
  await expect(cell(ada, "C4")).toHaveText("");
});

test("names beside the sheet write references to a note and a card's port, and the value follows the port", async () => {
  await cell(ada, "B4").click();
  await ada.locator(".sheet-find").fill("target");
  await ada.locator('[data-sheet-name="Target!text"]').click();
  await expect(bar(ada)).toHaveValue("=Target!text");
  await bar(ada).press("Enter");
  await expect(cell(ada, "B4")).toHaveText("25");
  await ada.locator(".sheet-find").fill("");
  await type(ada, "B5", "=SUM(Feed!orders.lines.qty)");
  await expect(cell(ada, "B5")).toHaveText("7");
  // what the table reads, across the grid: the same channels its wires draw
  const reads = ada.locator(".sheet-side-part").nth(1).locator(".sheet-list").first().locator(".sheet-chip");
  await expect(reads).toHaveCount(3);
  await expect(reads.filter({ hasText: "Parts" })).toHaveCount(1);
  await expect(reads.filter({ hasText: "Target" })).toHaveCount(1);
  await expect(reads.filter({ hasText: "Feed" })).toHaveCount(1);
  await tool("send_to_port", { panel: ids.feed, port: "orders", value: { lines: [{ part: "Hinge", qty: 30 }] } });
  await expect(cell(ada, "B5")).toHaveText("30");
  await cell(ada, "B5").click();
  await settle(ada, 300);
  await ada.screenshot({ path: `${SHOTS}/06_sheet-full-size-night.png` });
});

test("many cells: a drag totals them, copy and paste move a formula, ⌘D fills down, Enter on the last row adds one", async () => {
  const a = (await cell(ada, "B2").boundingBox())!;
  const b = (await cell(ada, "B5").boundingBox())!;
  await ada.mouse.move(a.x + 20, a.y + 10);
  await ada.mouse.down();
  await ada.mouse.move(b.x + 20, b.y + 10, { steps: 4 });
  await ada.mouse.up();
  await expect(ada.locator(".sheet-name-box")).toHaveText("B2:B5");
  await expect(ada.locator(".sheet-status")).toContainText("Sum 148"); // the note's 25 is text: counted as filled, not summed
  await expect(ada.locator(".sheet-status")).toContainText("4 filled");

  // a formula copied one row down reads one row down
  await cell(ada, "C3").click();
  await ada.keyboard.press(`${MOD}+c`);
  await cell(ada, "C4").click();
  await ada.keyboard.press(`${MOD}+v`);
  await cell(ada, "C4").click();
  await expect(bar(ada)).toHaveValue("=B4/B3");
  // fill down from C3 over C3:C5
  await cell(ada, "C3").click();
  await ada.keyboard.press("Shift+ArrowDown");
  await ada.keyboard.press("Shift+ArrowDown");
  await ada.keyboard.press(`${MOD}+d`);
  await cell(ada, "C5").click();
  await expect(bar(ada)).toHaveValue("=B5/B4");
  await expect(cell(ada, "C5")).toHaveText("1.2");

  // Enter on the last row makes the next
  const rowsBefore = await ada.evaluate((id) => (window as unknown as { __foundation: { getState(): { tables: Record<string, { rows: number }> } } }).__foundation.getState().tables[id].rows, ids.summary);
  await cell(ada, `A${rowsBefore}`).scrollIntoViewIfNeeded();
  await cell(ada, `A${rowsBefore}`).click();
  await ada.keyboard.type("Last");
  await ada.keyboard.press("Enter");
  await expect(ada.locator(".sheet-name-box")).toHaveText(`A${rowsBefore + 1}`);
  await expect(ada.locator(".sheet-size")).toContainText(`${rowsBefore + 1}`);
});

test("tabs go to the grid's other tables, the card has the same door, and another person sees the edits", async () => {
  await ada.locator(`[data-sheet-tab="${ids.parts}"]`).click();
  await expect(ada.locator(`.sheet-page[data-sheet="${ids.parts}"]`)).toBeVisible();
  await expect(ada.locator(".sheet-title")).toHaveValue("Parts");
  // Parts feeds Summary by formula: said beside it
  await expect(ada.locator(".sheet-side .sheet-chip.is-formula")).toContainText(["Summary"]);
  // a change here reaches what reads it, and Kai's card of the same table
  await type(ada, "B2", "14");
  await expect.poll(() => kai.locator(`.obj-slot[data-obj-id="${ids.parts}"] .sheet`).innerText()).toMatch(/Bracket\s+14/);
  await expect.poll(() => kai.locator(`.obj-slot[data-obj-id="${ids.summary}"] .sheet`).innerText()).toMatch(/On hand\s+26/);
  // Close goes back to the grid; the card's own button opens the sheet again
  await ada.locator(".sheet-page .f-pill.is-quiet").click();
  await expect(ada.locator(".sheet-page")).toHaveCount(0);
  await ada.locator(`.obj-slot[data-obj-id="${ids.summary}"] [data-table-sheet]`).click({ force: true });
  await expect(ada.locator(`.sheet-page[data-sheet="${ids.summary}"]`)).toBeVisible();
  await expect(cell(ada, "B2")).toHaveText("26");
  // a viewer-safe read: Esc on a single cell closes it
  await cell(ada, "A1").click();
  await ada.keyboard.press("Escape");
  await expect(ada.locator(".sheet-page")).toHaveCount(0);
});
