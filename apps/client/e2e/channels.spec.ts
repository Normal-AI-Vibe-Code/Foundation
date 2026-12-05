/**
 * Data channels under the sections, and formulas that read the grid (2026-12-03, Josh: "the data channels or
 * routes that go through the grid should go under the sections, and really only be faintly visible, but shown
 * more clearly if you roll over one of the outputs or inputs"; formulas that "can reference other tables and
 * objects within the Foundation Grid"; "the same data flow system that can see inter-section data channels, and
 * inter-object data channels"). In a real browser, on its own server:
 *
 *  1. a table's formulas read another table's column by its header, a note's words, what is on a card's port
 *     and a section's counts, and follow them when they change
 *  2. each of those is a channel on the one wire system, drawn from the thing read into the table that reads it:
 *     inter-section and inter-object alike, beside the app wire
 *  3. at rest both wire layers lie under the sections (a card covers a channel that passes under it)
 *  4. the pointer on a table's input nub brings the layer over the cards, lights the channels into that table,
 *     and steps the others back; off it, the layer goes back under
 *  5. the same for an app's port and its wire
 */

import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CLIENT, frame, person, sectionBox, settle } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-03_channels-sheets";

let ada: Page;
let ctx: BrowserContext;
let board = "";
const ids: Record<string, string> = {};

const tool = async <T = unknown>(name: string, data: object): Promise<T> => {
  const r = await ctx.request.post(`${CLIENT}/api/boards/${board}/tools/${name}`, { data: { request_id: `${name}-${Math.random()}`, ...data } });
  if (!r.ok()) throw new Error(`${name}: ${r.status()} ${await r.text()}`);
  return ((await r.json()) as { result: T }).result;
};
const sheetText = (p: Page, id: string) => p.locator(`.obj-slot[data-obj-id="${id}"] .sheet`).innerText();
const layers = (p: Page) =>
  p.evaluate(() => {
    const z = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).zIndex : null;
    };
    const pipes = [...document.querySelectorAll<SVGGElement>(".wire-layer .pipe")].filter((g) => g.style.display !== "none");
    return {
      sheetZ: z(".wire-layer"),
      portZ: z(".port-layer:not(.port-over)"),
      sheet: pipes.map((g) => `${g.dataset.from}>${g.dataset.to}`).sort(),
      lit: pipes.filter((g) => g.classList.contains("is-hover")).map((g) => `${g.dataset.from}>${g.dataset.to}`).sort(),
      dim: pipes.filter((g) => getComputedStyle(g).getPropertyValue("--pipe-opacity").trim() === "0.1").length,
      app: [...document.querySelectorAll(".port-layer .pipe")].length,
      appLit: [...document.querySelectorAll(".port-layer .pipe.is-hover")].length,
    };
  });

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  const a = await person(browser, "Ada Test", "ada@normal.dev");
  ada = a.page;
  ctx = a.context;
  const made = await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Channels ${Date.now().toString(36)}` } });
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
  ids.summary = (
    await tool<{ id: string }>("add_table", {
      section: "Report",
      name: "Summary",
      columns: ["What", "Value"],
      rows: [
        ["Parts on hand", "=SUM(Parts!Qty)"],
        ["Stock value", "=SUMPRODUCT(Parts!Qty, Parts![Unit cost])"],
        ["Open lines", '=COUNTIF(Parts!Status, "open")'],
        ["Target", "=VALUE(Target!text)"],
        ["On order", "=SUM(Feed!orders.lines.qty)"],
        ["Cards in Inventory", "=Inventory!cards"],
        ["Short of target", '=IF(B2+B6<B5, "short", "enough")'],
      ],
    })
  ).id;
  // an app wire beside them, table to rows: the other half of the one system
  ids.fed = (await tool<{ id: string }>("add_table", { section: "Report", name: "Orders", columns: ["", ""], rows: [] })).id;
  await tool("connect", { from_panel: ids.feed, from_port: "orders", to_panel: ids.fed, to_port: "rows", label: "orders" });
  await ada.goto(`/?board=${encodeURIComponent(board)}`);
  await ada.waitForFunction(() => document.querySelectorAll(".table-card").length >= 3, undefined, { timeout: 30_000 });
  // a wide window, so the two sections are read at a size worth a picture
  await ada.setViewportSize({ width: 2400, height: 1100 });
  await frame(ada, "all");
});

/** a picture of the two sections the channels run between */
async function shot(name: string) {
  const boxes = await Promise.all(["Inventory", "Report"].map((n) => sectionBox(ada, n)));
  const x = Math.min(...boxes.map((b) => b.x)) - 24;
  const y = Math.min(...boxes.map((b) => b.y)) - 40;
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + 24;
  const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + 24;
  await ada.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x, y, width: right - x, height: bottom - y } });
}

test("formulas read a column by its header, a note, a card's port and a section, and follow them", async () => {
  await expect.poll(() => sheetText(ada, ids.summary)).toMatch(/Parts on hand\s+16/);
  const text = await sheetText(ada, ids.summary);
  expect(text).toMatch(/Stock value\s+102/);
  expect(text).toMatch(/Open lines\s+2/);
  expect(text).toMatch(/Target\s+25/);
  expect(text).toMatch(/On order\s+7/);
  expect(text).toMatch(/Cards in Inventory\s+3/);
  expect(text).toMatch(/Short of target\s+short/);
  // the port's value changes on the server: the formula that reads it follows, and what hangs off it
  await tool("send_to_port", { panel: ids.feed, port: "orders", value: { lines: [{ part: "Hinge", qty: 12 }] } });
  await expect.poll(() => sheetText(ada, ids.summary)).toMatch(/On order\s+12/);
  expect(await sheetText(ada, ids.summary)).toMatch(/Short of target\s+enough/);
});

test("every reference is a channel on the one wire system, and both layers rest under the sections", async () => {
  await settle(ada);
  const at = await layers(ada);
  // inter-section (Inventory → Report), from a table, a note, an app and the section itself
  const inventory = Object.entries(await sections(ada)).find(([, sec]) => sec.name === "Inventory")![0];
  expect(at.sheet).toEqual([ids.feed, ids.note, ids.parts, inventory].map((from) => `${from}>${ids.summary}`).sort());
  expect(at.sheet.length).toBe(4);
  expect(at.app).toBe(1);
  expect(at.sheetZ).toBe("-1");
  expect(at.portZ).toBe("-1");
  expect(at.lit).toEqual([]);
  // a channel's end at the reading table is under that table: the card, not the wire, is what's there
  const top = await ada.evaluate((id) => {
    const card = document.querySelector(`.obj-slot[data-obj-id="${id}"] .table-card`)!.getBoundingClientRect();
    const el = document.elementFromPoint(card.left + 30, card.top + 26);
    return { inCard: !!el?.closest(".table-card"), svg: !!el?.closest("svg.wire-layer, svg.port-layer") };
  }, ids.summary);
  expect(top).toEqual({ inCard: true, svg: false });
  await shot("01_channels-at-rest-night");
});

const sections = (p: Page) => p.evaluate(() => (window as unknown as { __foundation: { getState(): { sections: Record<string, { name: string }> } } }).__foundation.getState().sections);

test("the pointer on a table's input lifts the layer and lights the channels into it; off it, they go back under", async () => {
  const nub = ada.locator(`.obj-slot[data-obj-id="${ids.summary}"] .nub-in`);
  await expect(nub).toBeVisible();
  expect(await nub.getAttribute("aria-label")).toMatch(/^Reads Parts, .* by formula/);
  await nub.hover();
  await expect(ada.locator(".wire-layer.is-lifted")).toHaveCount(1);
  const lit = await layers(ada);
  expect(lit.sheetZ).toBe("54");
  expect(lit.lit.length).toBe(4);
  expect(lit.lit.every((e) => e.endsWith(`>${ids.summary}`))).toBe(true);
  await settle(ada, 300);
  await shot("02_summary-input-lit-night");

  // the giving side of Parts: only what Parts feeds is lit, the rest step back
  await ada.locator(`.obj-slot[data-obj-id="${ids.parts}"] .nub-out`).hover();
  await expect.poll(async () => (await layers(ada)).lit).toEqual([`${ids.parts}>${ids.summary}`]);
  expect((await layers(ada)).dim).toBe(3);
  await shot("03_parts-output-lit-night");

  await ada.mouse.move(1200, 1080);
  await expect(ada.locator(".wire-layer.is-lifted")).toHaveCount(0);
  expect((await layers(ada)).sheetZ).toBe("-1");
});

test("an app's port does the same for its wire", async () => {
  // the pill stands half out of its card: the pointer comes to its outer half (the card's own edge has the inner)
  const box = (await ada.locator(`.port.port-out[data-panel="${ids.feed}"]`).first().boundingBox())!;
  await ada.mouse.move(box.x + box.width - 1.5, box.y + box.height / 2);
  await expect(ada.locator(".port-layer.is-lifted")).toHaveCount(1);
  const lit = await layers(ada);
  expect(lit.portZ).toBe("55");
  expect(lit.appLit).toBe(1);
  await settle(ada, 300);
  await shot("04_app-port-lit-night");
  await ada.mouse.move(1200, 1080);
  await expect(ada.locator(".port-layer.is-lifted")).toHaveCount(0);
  expect((await layers(ada)).portZ).toBe("-1");
});

test("#/design shows the sheet and the channels, by day and by night", async () => {
  await ada.setViewportSize({ width: 1440, height: 900 });
  for (const when of ["day", "night"] as const) {
    await ada.evaluate((n) => localStorage.setItem("foundation-night", n), when === "day" ? "0" : "1");
    await ada.goto("/#/design");
    await ada.reload();
    expect(await ada.evaluate(() => document.documentElement.classList.contains("is-night"))).toBe(when === "night");
    const section = ada.locator('[data-design-section="Sheet and channels"]');
    await expect(section.locator("[data-design-sheet] .sheet-reads")).toHaveCount(1);
    // at rest the wires are under the section's paper; lit, over the cards
    const z = await section.locator(".design-channel-wires").evaluateAll((els) => els.map((el) => getComputedStyle(el).zIndex));
    expect(z).toEqual(["-1", "5"]);
    await section.locator(".design-channels").scrollIntoViewIfNeeded();
    await settle(ada, 500);
    await section.locator(".design-channels").screenshot({ path: `${SHOTS}/07_design-channels-${when}.png` });
    await section.locator("[data-design-sheet]").scrollIntoViewIfNeeded();
    await section.locator("[data-design-sheet]").screenshot({ path: `${SHOTS}/08_design-sheet-${when}.png` });
  }
});
