/**
 * The neuron view, in a real browser (2026-11-30, Josh: "I don't seem to be able to interact with PartForm and
 * BomForm … there should be some initial interaction, and also the ability to clearly see its data outputs and
 * inputs on a meta panel that puts the vibe coded app or section at the center … the agent council at the top …
 * pull out the parts list information into a CSV like data-table"):
 *
 *  1. `#/design` draws it from a made-up section, day and night: lanes in and out tinted by type, packets only on
 *     a lane whose source holds a value, a connector's lists, a page that isn't live, the console; nothing spills
 *  2. a section's header opens it on that section: its council over it, a wire across its edge as a lane with the
 *     server's word on the table it fills, its open ports, a table's rows as CSV; a card inside opens as its own
 *     subject; Esc puts it away; ⌘K opens it on the grid, with the address for other programs
 *  3. a connector whose system isn't configured says why, in the system's words, and offers nothing to pull
 *  (2026-12-02) roads a little thinner with vehicles on the live ones, a shape per kind of data, masked to the road
 *  and under its deck; no dotted roads; the words ride the road itself; rolled over, a vehicle pulls off to the side
 *  and a callout says what it carries. Under the subject, where its app's code lives and its connections over time:
 *  a wire taken off from there, the taking off undone and redone, and put back from its entry.
 *  4. an app behind a sign-in (a page of the built-in browser, as PartForm is): not live, the card has a first
 *     press in its middle; the view says the page isn't open and offers Go live; live, the table on its page is
 *     offered, pulled into a table wired from the card, and taken as CSV. Someone who isn't an admin is offered
 *     nothing from the page. Skipped where there is no browser for the server to drive.
 */

import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CLIENT, person, settle, waitLive } from "./helpers";

const SHOTS = "../../docs/evidence/2026-11-30_neuron-view";
const STANDIN = `http://127.0.0.1:${process.env.E2E_SLACK_PORT ?? 4440}/e2e/page.html`;

type Panel = { id: string; name: string; url?: string; sectionId: string; ports?: Array<{ id: string; name: string; outlet?: string }> };
type Store = { getState(): { panels: Record<string, Panel>; tables: Record<string, { id: string; name: string; sectionId: string }>; sections: Record<string, { id: string; name: string; host?: string }>; links: Record<string, { id: string; from: { panel: string; port: string }; to: { panel: string } }> }; setState(p: object): void };
const state = (p: Page) => p.evaluate(() => (window as unknown as { __foundation: Store }).__foundation.getState());
const frameSection = (p: Page, id: string) => p.evaluate((i) => (window as unknown as { __foundation: Store }).__foundation.setState({ snapRequest: { kind: "section", id: i, nonce: Math.random() } }), id);

let ada: Page;
let ctx: BrowserContext;
let board = "";
let SEC = "";
let APP = "";
let TABLE = "";
let BOM = "";
let REPO_APP = "";

/** put the pointer on a road, on its lead just outside the column */
async function rollOver(p: Page, view: ReturnType<Page["locator"]>, road: string) {
  const pt = await view.locator(`g.neuron-road[data-road="${road}"] .neuron-road-core`).evaluate((e) => {
    const path = e as SVGPathElement;
    const total = path.getTotalLength();
    const q = path.getPointAtLength(path.closest(".is-in") ? total - 40 : 40);
    const m = path.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  });
  await p.mouse.move(pt.x - 30, pt.y + 60);
  await p.mouse.move(pt.x, pt.y, { steps: 4 });
}

const tool = async <T = unknown>(name: string, data: object, on = board, c = ctx): Promise<T> => {
  const r = await c.request.post(`${CLIENT}/api/boards/${on}/tools/${name}`, { data: { request_id: `${name}-${Math.random()}`, ...data } });
  if (!r.ok()) throw new Error(`${name}: ${r.status()} ${await r.text()}`);
  return ((await r.json()) as { result: T }).result;
};
/** nothing in the view is wider than the view, and no text is cut by its own box */
const spills = (p: Page, root: string) =>
  p.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>(".neuron-node, .neuron-callout, .neuron-record, .neuron-address, .neuron-core-card, .neuron-console-head, .neuron-column")].filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
    }).map((n) => `${n.className.slice(0, 60)} ${Math.round(n.getBoundingClientRect().left - box.left)}..${Math.round(n.getBoundingClientRect().right - box.left)} of ${Math.round(box.width)}`);
  }, root);

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  const a = await person(browser, "Admin", "admin@normal.dev");
  ada = a.page;
  ctx = a.context;
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: CLIENT });
  const made = await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Neuron ${Date.now().toString(36)}` } });
  board = ((await made.json()) as { id: string }).id;
  await tool("add_section", { name: "Supply" });
  await tool("add_section", { name: "Floor" });
  APP = (await tool<{ id: string }>("add_panel", { section: "Floor", panel: "app", name: "Parts feed", text: "emits the parts list", ports: [{ name: "parts", dir: "out", type: "bom" }, { name: "spare", dir: "out", type: "text" }] })).id;
  TABLE = (await tool<{ id: string }>("add_table", { section: "Supply", name: "Parts", columns: ["", "", ""], rows: [] })).id;
  BOM = (await tool<{ id: string }>("add_panel", { section: "Supply", panel: "connector", name: "BomForm", connector: "bomform", text: "BOMs, certification, critical components", ports: [{ name: "in", dir: "in", type: "json" }, { name: "out", dir: "out", type: "json" }] })).id;
  REPO_APP = (await tool<{ id: string }>("add_panel", { section: "Supply", panel: "app", name: "Parts app", repo: "C:/Dev/Nowhere-e2e" })).id;
  await tool("send_to_port", { panel: APP, port: "parts", value: [{ part: "bolt M6", qty: 40, vendor: "Fastco" }, { part: "bracket, bent", qty: 2, vendor: "Bendit" }, { part: "motor 48V", qty: 6, vendor: "Volta" }] });
  await tool("connect", { from_panel: APP, from_port: "parts", to_panel: TABLE, to_port: "rows", label: "the parts list" });
  await ada.goto(`/?board=${board}`);
  await waitLive(ada);
  await expect.poll(async () => (await state(ada)).tables[TABLE]?.name).toBe("Parts");
  SEC = (await state(ada)).tables[TABLE].sectionId;
});
test.afterAll(async () => {
  await ctx?.close();
});

test("1 · #/design: lanes by type, packets only where something flows, a connector's lists, a page that isn't live; day and night", async () => {
  for (const when of ["day", "night"] as const) {
    await ada.evaluate((n) => localStorage.setItem("foundation-night", n), when === "day" ? "0" : "1");
    await ada.goto("/#/design");
    await ada.reload();
    expect(await ada.evaluate(() => document.documentElement.classList.contains("is-night"))).toBe(when === "night");
    const demo = ada.locator('[data-design-neuron="section"]');
    await demo.scrollIntoViewIfNeeded();
    const view = demo.locator(".neuron");
    await expect(view.locator("[data-neuron-stage]")).toHaveAttribute("data-neuron-stage", "open");
    await expect(view.locator('[data-neuron-side="in"] .neuron-node.is-lane')).toHaveCount(2);
    await expect(view.locator('[data-neuron-side="out"] .neuron-node.is-lane')).toHaveCount(2);
    // every node has a road, and a road's tone is its type's: cad and text differ
    const nodes = await view.locator(".neuron-node").count();
    await expect(view.locator("g.neuron-road")).toHaveCount(nodes);
    await expect.poll(() => view.locator("g.neuron-road path.neuron-road-bed").evaluateAll((ps) => ps.every((p) => (p.getAttribute("d") ?? "").startsWith("M")))).toBe(true);
    const stroke = (id: string) => view.locator(`g.neuron-road[data-road="${id}"] .neuron-road-core`).evaluate((e) => getComputedStyle(e).stroke);
    expect(await stroke("in:l1")).not.toBe(await stroke("in:l2"));
    // vehicles ride only a road whose source holds a value (the note's text isn't a panel's output), in its type's shape
    await expect(view.locator('g.neuron-road[data-road="in:l1"] .neuron-vehicle')).toHaveCount(3);
    await expect(view.locator('g.neuron-road[data-road="in:l2"] .neuron-vehicle')).toHaveCount(0);
    await expect(view.locator('g.neuron-road[data-road="in:l1"]')).toHaveAttribute("data-vehicle", "disc");
    await expect(view.locator('g.neuron-road[data-road="in:l2"]')).toHaveAttribute("data-vehicle", "capsule");
    // masked to the road's own width, under its deck; and they move
    expect(await view.locator('g.neuron-road[data-road="in:l1"] .neuron-road-traffic').getAttribute("mask")).toMatch(/^url\(#/);
    const at = () => view.locator('g.neuron-road[data-road="in:l1"] .neuron-vehicle').first().evaluate((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)}`; });
    const p0 = await at();
    await settle(ada, 400);
    expect(await at(), "a vehicle drives").not.toBe(p0);
    // a little thinner than before (18), and no dotted road anywhere
    expect(await view.locator('g.neuron-road[data-road="in:l1"] .neuron-road-bed').evaluate((e) => getComputedStyle(e).strokeWidth)).toBe("12px");
    expect(await view.locator("g.neuron-road.is-maybe .neuron-road-core").evaluateAll((els) => els.filter((e) => !["none", "1px", "1"].includes(getComputedStyle(e).strokeDasharray)).length)).toBe(0);
    // roads keep to the grid's rules: every straight run is level, upright or 45°
    const runs = await view.locator("g.neuron-road path.neuron-road-bed").evaluateAll((ps) =>
      ps.flatMap((p) => {
        const nums = (p.getAttribute("d") ?? "").split(/(?=[MLQ])/).map((s) => ({ c: s[0], n: s.slice(1).trim().split(/[ ,]+/).map(Number) }));
        const out: number[] = [];
        let at = [0, 0];
        for (const s of nums) {
          const to = s.n.slice(-2);
          if (s.c === "L") {
            const dx = Math.abs(to[0] - at[0]);
            const dy = Math.abs(to[1] - at[1]);
            if (dx + dy > 6) out.push(Math.min(dx, dy, Math.abs(dx - dy)));
          }
          at = to;
        }
        return out;
      }),
    );
    expect(Math.max(0, ...runs), "a run that is neither level, upright nor 45°").toBeLessThan(1.5);
    // a road meets the column at its edge, and its words ride the road itself just outside: in on the left, out on the right
    const col = (await view.locator(".neuron-column").boundingBox())!;
    await expect(view.locator("g.neuron-road-text textPath").first()).toBeAttached();
    // (a road whose straight run is too short to hold words carries none: its callout says them)
    const words = (side: "in" | "out") => view.locator(`g.neuron-road.is-${side} .neuron-road-text`).evaluateAll((els) =>
        els.flatMap((g) => [...g.querySelectorAll("text")].filter((t) => t.textContent).map((t) => ({ left: t.getBoundingClientRect().left, right: t.getBoundingClientRect().right, id: g.getAttribute("data-neuron-label"), text: t.textContent }))),
      );
    const ins = await words("in");
    const outs = await words("out");
    expect(ins.length + outs.length, "most roads carry their words").toBeGreaterThan(4);
    for (const o of ins) expect(o.right, JSON.stringify(o)).toBeLessThanOrEqual(col.x);
    for (const o of outs) expect(o.left, JSON.stringify(o)).toBeGreaterThanOrEqual(col.x + col.width);
    await expect(view.locator('[data-neuron-label="in:l1"]')).toHaveAttribute("data-words", /designs → parts & BOM lines/);
    // fitted to their straight lead: no road's words climb its bends (each text box is about as flat as one line)
    expect(await view.locator(".neuron-road-text text").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > 22).map((e) => e.textContent))).toEqual([]);
    // rolled over: a vehicle pulls off beside the road, the words give way to a callout of what it carries
    await rollOver(ada, view, "in:l1");
    await expect(view.locator('[data-neuron-callout="in:l1"]')).toBeVisible();
    await expect(view.locator('[data-neuron-callout="in:l1"]')).toContainText("cad");
    await expect(view.locator('[data-neuron-callout="in:l1"]')).toContainText("designs → parts & BOM lines");
    await expect(view.locator('g.neuron-road[data-road="in:l1"] .neuron-parked')).toHaveCount(1);
    await settle(ada, 700);
    await demo.screenshot({ path: `${SHOTS}/12_design-roll-over-${when}.png` });
    await ada.mouse.move(2, 2);
    await expect(view.locator("[data-neuron-callout]")).toHaveCount(0);
    // under the subject: where its app's code lives, and its connections over time
    await expect(view.locator('[data-neuron-source] [data-neuron-repo-kind="github"]')).toContainText("joshleong/PartForm");
    await expect(view.locator("[data-neuron-source] .neuron-commit")).toHaveCount(3);
    await expect(view.locator("[data-neuron-history] .neuron-wire")).toHaveCount(5);
    await expect(view.locator('[data-neuron-history] .neuron-wire[data-neuron-wire="l0"][data-neuron-did="disconnected"] [data-neuron-revert]')).toBeEnabled();
    await expect(view.locator('[data-neuron-history] .neuron-wire[data-neuron-wire="l0"][data-neuron-did="connected"] [data-neuron-revert]')).toBeDisabled();
    // the connector's lists: one on its out port, one pulled, one not; the page says what to do
    await expect(view.locator('[data-neuron-system="bom"][data-neuron-outlet]')).toHaveCount(3);
    await expect(view.locator('[data-neuron-outlet="costs"] [data-neuron-pull]')).toHaveText("Pulling…");
    await expect(view.locator('[data-neuron-outlet="critical.undocumented"] [data-neuron-pull]')).toHaveText("Show its table");
    await expect(view.locator('[data-neuron-system="part"] [data-neuron-why]')).toContainText("Go live on the card first");
    await expect(view.locator("[data-neuron-golive]")).toBeVisible();
    await expect(view.locator(".neuron-console-line")).toHaveCount(5);
    await expect(view.locator("[data-neuron-council] .council")).toHaveAttribute("data-council", "2");
    expect(await spills(ada, '[data-design-neuron="section"] .neuron')).toEqual([]);
    expect(await spills(ada, '[data-design-neuron="card"] .neuron')).toEqual([]);
    expect(await spills(ada, '[data-design-neuron="grid"] .neuron')).toEqual([]);
    // under 1040 px the stage folds: the subject first, plain lists, no roads
    await expect(ada.locator('[data-design-neuron="card"] [data-neuron-stage]')).toHaveAttribute("data-neuron-stage", "folded");
    await expect(ada.locator('[data-design-neuron="card"] svg.neuron-roads')).toHaveCount(0);
    await expect(ada.locator('[data-design-neuron="card"] .neuron-node-says').first()).toBeVisible();
    // a viewer's: nothing to pull, no address
    await expect(ada.locator('[data-design-neuron="card"] [data-neuron-pull]')).toHaveCount(0);
    await expect(ada.locator('[data-design-neuron="card"] [data-neuron-mcp]')).toHaveCount(0);
    await settle(ada, 600);
    await demo.screenshot({ path: `${SHOTS}/01_design-section-${when}.png` });
    await ada.locator('[data-design-neuron="card"]').screenshot({ path: `${SHOTS}/02_design-card-520-${when}.png` });
    await ada.locator('[data-design-neuron="grid"]').screenshot({ path: `${SHOTS}/03_design-grid-400-${when}.png` });
    // picked up, a node moves and its road goes with it; let go, it rests inside its field
    const node = view.locator('.neuron-node[data-neuron-lane="l2"]');
    const road = view.locator('g.neuron-road[data-road="in:l2"] .neuron-road-bed');
    await demo.scrollIntoViewIfNeeded();
    await node.scrollIntoViewIfNeeded();
    const d0 = await road.getAttribute("d");
    const n0 = (await node.boundingBox())!;
    await ada.mouse.move(n0.x + 20, n0.y + n0.height - 6);
    await ada.mouse.down();
    await ada.mouse.move(n0.x + 50, n0.y + n0.height - 96, { steps: 6 });
    await expect(node).toHaveClass(/is-held/);
    expect(await road.getAttribute("d")).not.toBe(d0);
    await ada.mouse.up();
    await settle(ada, 900);
    const n1 = (await node.boundingBox())!;
    const field = (await view.locator('[data-neuron-side="in"]').boundingBox())!;
    expect(n0.y - n1.y, "it stayed where it was put (and glided a little on)").toBeGreaterThan(40);
    expect(n1.x >= field.x && n1.x + n1.width <= field.x + field.width + 1 && n1.y >= field.y).toBe(true);
  }
});

test("2 · a section's header opens it: council, a wire as a lane, open ports, CSV of a table; a card as its own subject; Esc; the grid from ⌘K", async () => {
  await ada.goto(`/?board=${board}`);
  await waitLive(ada);
  await frameSection(ada, SEC);
  await settle(ada, 1200);
  // at rest its header says so beside its council; under the pointer the same press is in its tools
  const header = ada.locator(`.section-card[data-section-id="${SEC}"] .section-header`);
  await expect(header.locator("[data-sec-neuron]")).toBeVisible();
  await header.hover();
  await header.locator(".sec-neuron").click();
  const view = ada.locator(".neuron:not(.is-inline)");
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute("data-neuron", "section");
  await expect(view.locator(".neuron-title")).toHaveText("Supply");
  // the wire from the other section comes in as one lane, in the bom tone, saying what the server did with it
  const lane = view.locator('[data-neuron-side="in"] .neuron-node.is-lane[data-neuron-type="bom"]');
  await expect(lane).toHaveCount(1);
  await expect(lane).toContainText("Parts feed");
  // what's on it, small, on its node; what the server did with it, on its road's label
  await expect(lane.locator(".flow-sample td").first()).toHaveText("bolt M6");
  const wire = await lane.getAttribute("data-neuron-lane");
  await expect(view.locator(`[data-neuron-label="in:${wire}"]`)).toHaveAttribute("data-words", /3 of 3 rows → Parts/);
  await expect(view.locator(`g.neuron-road[data-road="in:${wire}"] .neuron-vehicle`)).toHaveCount(3);
  await expect(view.locator(`g.neuron-road[data-road="in:${wire}"]`)).toHaveAttribute("data-vehicle", "hex");
  await expect(view.locator('[data-neuron-side="out"] .neuron-node.is-lane')).toHaveCount(0);
  // its open ports: the connector's in and out, each a node with a faint road
  await expect(view.locator('[data-neuron-side="in"] .neuron-node.is-port')).toHaveCount(1);
  await expect(view.locator('[data-neuron-side="out"] .neuron-node.is-port')).toHaveCount(1);
  // the subject's column is outlined, its council on top and its console at its foot, inside it
  const colBox = (await view.locator(".neuron-column").boundingBox())!;
  const consoleBox = (await view.locator("[data-neuron-console]").boundingBox())!;
  expect(consoleBox.x >= colBox.x - 1 && consoleBox.x + consoleBox.width <= colBox.x + colBox.width + 1).toBe(true);
  expect(await view.locator(".neuron-column").evaluate((e) => getComputedStyle(e).borderLeftWidth)).toBe("1px");
  // its council stands over it, in the view's flow
  await expect(view.locator("[data-neuron-council] .council.is-inline")).toBeVisible();
  // the fed table's rows, as CSV (a cell with a comma is quoted)
  await view.locator(`[data-neuron-table="${TABLE}"] button`, { hasText: "Copy CSV" }).click();
  await expect.poll(() => ada.evaluate(() => navigator.clipboard.readText())).toBe('part,qty,vendor\r\nbolt M6,40,Fastco\r\n"bracket, bent",2,Bendit\r\nmotor 48V,6,Volta\r\n');
  // the address for other programs is this grid's
  await expect(view.locator("[data-neuron-mcp] code")).toHaveText(new RegExp(`/mcp\\?board=${board}$`));
  // how to connect, in steps, and held back (see-through) while nothing is connected
  await expect(view.locator("[data-neuron-mcp-state]")).toHaveText(/Not connected yet/);
  await expect(view.locator('[data-neuron-connect="tools"]')).toBeVisible();
  await expect(view.locator('[data-neuron-connect="code"]')).toBeVisible();
  await expect(view.locator(".neuron-steps > li")).toHaveCount(3);
  expect(await view.locator('[data-neuron-node="mcp"] .neuron-node-body').evaluate((e) => Number(getComputedStyle(e).opacity))).toBeLessThan(0.7);
  // the cards are paper, not colour: no stripe of a type's tone on any of them
  expect(await view.locator(".neuron-node-body").evaluateAll((els) => els.filter((e) => parseFloat(getComputedStyle(e).borderLeftWidth) > 1 || parseFloat(getComputedStyle(e).borderRightWidth) > 1).length)).toBe(0);
  // the console: what happened in this section
  await expect(view.locator(".neuron-console-line").first()).toBeVisible();
  expect(await spills(ada, ".neuron:not(.is-inline)")).toEqual([]);
  await settle(ada, 700);
  await ada.screenshot({ path: `${SHOTS}/04_section-night.png` });

  // where the app in it keeps its code: a folder This computer's grid doesn't watch says so
  await expect(view.locator(`[data-neuron-repo="${REPO_APP}"]`)).toContainText(/isn't one of the projects|This computer/);
  // its connections over time: the wire that feeds it, made by Admin
  const made = view.locator(`[data-neuron-history] .neuron-wire[data-neuron-wire="${wire}"][data-neuron-did="connected"]`);
  await expect(made).toContainText("Parts feed → Parts");
  await expect(made).toContainText("by Admin");
  // taken off from there: the lane goes; undone, it's back; redone, gone again
  await made.locator("[data-neuron-revert]").click();
  await expect.poll(async () => !!(await state(ada)).links[wire!]).toBe(false);
  await expect(lane).toHaveCount(0);
  await view.locator("[data-neuron-wire-undo]").click();
  await expect.poll(async () => !!(await state(ada)).links[wire!]).toBe(true);
  await expect(lane).toHaveCount(1);
  await view.locator("[data-neuron-wire-redo]").click();
  await expect.poll(async () => !!(await state(ada)).links[wire!]).toBe(false);
  await expect(view.locator("[data-neuron-wire-undo]")).toBeEnabled();
  await expect(view.locator("[data-neuron-wire-redo]")).toBeDisabled();
  // the history keeps the taking off (twice: the press and the redo); its entry puts it back, under its own id
  const off = view.locator(`[data-neuron-history] .neuron-wire[data-neuron-wire="${wire}"][data-neuron-did="disconnected"]`).first();
  await expect(off).toBeVisible({ timeout: 15_000 });
  await settle(ada, 500);
  await ada.screenshot({ path: `${SHOTS}/13_history-night.png` });
  await off.locator("[data-neuron-revert]").click();
  await expect.poll(async () => (await state(ada)).links[wire!]?.to.panel).toBe(TABLE);
  await expect(lane).toHaveCount(1);

  // a card inside is a subject of its own: the table, with the lane into it
  await view.locator(`[data-neuron-card="${TABLE}"]`).click();
  await expect(view).toHaveAttribute("data-neuron", "card");
  await expect(view.locator(".neuron-title")).toHaveText("Parts");
  await expect(view.locator('[data-neuron-side="in"] .neuron-node.is-lane')).toHaveCount(1);
  await expect(view.locator(".neuron-crumb")).toHaveCount(3);
  await view.locator(".neuron-crumb-btn", { hasText: "Supply" }).click();
  await expect(view).toHaveAttribute("data-neuron", "section");

  // Esc puts it away: it folds back into the grid, and the grid is as it was (no copy left, no transform)
  await ada.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(ada.locator(".neuron-ghost")).toHaveCount(0);
  await expect.poll(() => ada.locator(".grid-viewport").evaluate((e) => [getComputedStyle(e).transform, getComputedStyle(e).opacity, e.getAnimations().length].join(" "))).toBe("none 1 0");
  await expect(ada.locator(`.section-card[data-section-id="${SEC}"]`)).toBeVisible();

  // the grid's: everything is inside it; what reaches it from outside, and how other programs reach it
  // by day
  await ada.evaluate(() => localStorage.setItem("foundation-night", "0"));
  await ada.reload();
  await waitLive(ada);
  await ada.keyboard.press("ControlOrMeta+k");
  await ada.keyboard.type("Neuron view");
  await ada.locator(".cmd-row-label", { hasText: "Neuron view of this grid" }).click();
  await expect(view).toHaveAttribute("data-neuron", "grid");
  await expect(view.locator('[data-neuron-side="in"] .neuron-node.is-system')).toHaveCount(1);
  await expect(view.locator("[data-neuron-mcp]")).toBeVisible();
  await settle(ada, 900);
  await ada.screenshot({ path: `${SHOTS}/05_grid-day.png` });
  await ada.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await ada.evaluate(() => localStorage.setItem("foundation-night", "1"));
  await ada.reload();
  await waitLive(ada);
});

test("3 · a connector whose system isn't configured says why and offers nothing to pull", async () => {
  // from the connector card's own button
  await frameSection(ada, SEC);
  await settle(ada, 1000);
  await ada.locator(`.obj-slot[data-obj-id="${BOM}"] [data-connector-neuron]`).click();
  const view = ada.locator(".neuron:not(.is-inline)");
  await expect(view).toHaveAttribute("data-neuron", "card");
  await expect(view.locator(`[data-neuron-system="${BOM}"] [data-neuron-why]`)).toContainText(/BomForm is offline/);
  await expect(view.locator("[data-neuron-pull]")).toHaveCount(0);
  await settle(ada, 500);
  await ada.screenshot({ path: `${SHOTS}/06_connector-offline-night.png` });
  await ada.keyboard.press("Escape");
});

test("4 · an app behind a sign-in: a first press on its card, Go live from the view, its page's table pulled into a table and taken as CSV", async () => {
  test.setTimeout(180_000);
  const asked = await ctx.request.post("/api/host-browser", { data: {} });
  test.skip(!asked.ok(), "no Edge, Chrome or Chromium on this computer for the server to drive");

  // on this spec's own grid: DeployForm's stand-in as a page of the built-in browser, filling a section (as PartForm does)
  await tool("add_section", { name: "DeployForm" });
  const made = await tool<{ id: string }>("add_panel", { section: "DeployForm", panel: "app", name: "DeployForm", url: STANDIN });
  await ada.goto(`/?board=${board}`);
  await waitLive(ada);
  await expect.poll(async () => Boolean((await state(ada)).panels[made.id])).toBe(true);
  // what the card's menu does with "Show it in the real browser"
  await ada.evaluate((id) => {
    const doc = (window as unknown as { __foundationBoard(): { doc: { getMap(n: string): { get(k: string): object; set(k: string, v: object): void } } } }).__foundationBoard().doc;
    const m = doc.getMap("objects");
    m.set(id, { ...m.get(id), via: "browser" });
  }, made.id);
  const card = (await state(ada)).panels[made.id];
  expect((await state(ada)).sections[card.sectionId].host, "it fills its section").toBe(card.id);
  await frameSection(ada, card.sectionId);
  await settle(ada, 1200);
  const host = ada.locator(`[data-host-page="${card.id}"]`);
  // never seen: its name, and the first press, in the middle of the card
  await expect(host).toHaveAttribute("data-host-page-state", "poster");
  await expect(host.locator("[data-host-page-first] .host-page-first-title")).toHaveText("DeployForm");
  await host.locator("[data-host-page-live]").click();
  await expect(host).toHaveAttribute("data-host-page-state", "live", { timeout: 60_000 });
  await expect.poll(async () => (await state(ada)).panels[card.id] && ((await state(ada)).panels[card.id] as unknown as { seenAt?: number }).seenAt, { timeout: 25_000 }).toBeTruthy();

  // a later visit: nothing is live until a person says so. The card shows its picture and, in its middle, what to press
  await ada.evaluate(() => sessionStorage.removeItem("foundation-pages-live"));
  await ada.reload();
  await waitLive(ada);
  await frameSection(ada, card.sectionId);
  await settle(ada, 1200);
  await expect(host).toHaveAttribute("data-host-page-state", "picture");
  const first = host.locator("[data-host-page-first]");
  await expect(first).toBeVisible();
  await expect(first.locator("[data-host-page-live]")).toHaveText("Go live");
  const fb = (await first.boundingBox())!;
  const hb = (await host.boundingBox())!;
  expect(Math.abs(fb.x + fb.width / 2 - (hb.x + hb.width / 2)), "in the middle of the card").toBeLessThan(4);
  // sized by the card, so it reads with the whole section in view (not a pill a few pixels tall)
  expect((await first.locator("[data-host-page-live]").boundingBox())!.height, "the press, on screen").toBeGreaterThanOrEqual(24);
  await ada.screenshot({ path: `${SHOTS}/07_page-first-press-night.png` });

  // its other press: the view. The page isn't open, so nothing is offered from it, and it says how to change that
  await first.locator("[data-host-page-first-neuron]").click();
  const view = ada.locator(".neuron:not(.is-inline)");
  await expect(view).toHaveAttribute("data-neuron", "card");
  await expect(view.locator(".neuron-portrait img")).toBeVisible();
  await expect(view.locator(`[data-neuron-system="${card.id}"] [data-neuron-why]`)).toContainText("Go live on the card first");
  await expect(view.locator("[data-neuron-outlet]")).toHaveCount(0);
  await settle(ada, 500);
  await ada.screenshot({ path: `${SHOTS}/08_page-not-live-night.png` });

  // Go live from there: back on the grid, at the card, and its page is live
  await view.locator("[data-neuron-golive]").click();
  await expect(view).toHaveCount(0);
  await expect(host).toHaveAttribute("data-host-page-state", "live", { timeout: 60_000 });
  await expect(first).toHaveCount(0);

  // now the view offers the table on its page, named by the heading over it
  await ada.locator(`.section-card[data-section-id="${card.sectionId}"] .section-header`).hover();
  await ada.locator(`.section-card[data-section-id="${card.sectionId}"] .sec-neuron`).click();
  const outlet = view.locator("[data-neuron-outlet]");
  await expect(outlet).toHaveCount(1, { timeout: 20_000 });
  await expect(outlet).toContainText("Customers");
  await expect(outlet).toContainText("3 rows × 2 columns");
  await expect(outlet.locator(".neuron-sample td").first()).toHaveText("Kapaa Works");
  await settle(ada, 600);
  await ada.screenshot({ path: `${SHOTS}/09_page-live-outlet-night.png` });

  // as CSV, every row
  await outlet.locator('[data-neuron-csv="copy"]').click();
  await expect.poll(() => ada.evaluate(() => navigator.clipboard.readText())).toBe("Customer,Stage\r\nKapaa Works,Installing\r\nHilo Air,Commissioned\r\nLanai Cold,Quoted\r\n");

  // pulled: a port on the card, a table in a section beside it, the wire between them, the rows in the table
  await outlet.locator("[data-neuron-pull]").click();
  await expect.poll(async () => Object.values((await state(ada)).tables).some((t) => t.name === "Customers · from DeployForm")).toBe(true);
  const st = await state(ada);
  const table = Object.values(st.tables).find((t) => t.name === "Customers · from DeployForm")!;
  const link = Object.values(st.links).find((l) => l.to.panel === table.id)!;
  expect(link.from.panel).toBe(card.id);
  expect(st.panels[card.id].ports?.find((p) => p.id === link.from.port)?.outlet).toMatch(/^page:customer_stage/);
  expect(st.sections[table.sectionId].name).toBe("DeployForm · data");
  // the view now shows it leaving as a lane, with the server's word on the table
  const out = view.locator('[data-neuron-side="out"] .neuron-node.is-lane');
  await expect(out).toHaveCount(1);
  await expect(out).toContainText("Customers · from DeployForm");
  await expect(view.locator(`[data-neuron-label="out:${await out.getAttribute("data-neuron-lane")}"]`)).toHaveAttribute("data-words", /3 of 3 rows → Customers · from DeployForm/);
  await expect(outlet.locator("[data-neuron-pull]")).toHaveText("Show its table");
  await settle(ada, 600);
  await ada.screenshot({ path: `${SHOTS}/10_page-pulled-lane-night.png` });

  // "Show its table" goes to it on the grid: the rows are there
  await outlet.locator("[data-neuron-pull]").click();
  await expect(view).toHaveCount(0);
  await expect(ada.locator(`.obj-slot[data-obj-id="${table.id}"] .sheet`)).toContainText("Kapaa Works", { timeout: 15_000 });
  await settle(ada, 1500);
  await ada.screenshot({ path: `${SHOTS}/11_pulled-table-on-grid-night.png` });

  // the same tool an agent has, here by the admin at their own browser (a person): the page is theirs to read
  const noLeave = await tool<{ outlets: unknown[]; why?: string }>("card_outlets", { card: card.id });
  expect(noLeave.outlets.length).toBe(1);
});
