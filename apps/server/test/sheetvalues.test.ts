/**
 * A table's formulas computed on the server (sheetvalues.ts): an agent's read_card gives each formula as typed
 * and what it comes to, by the browser's own engine and the same names beyond the tables; a wire out of a cell
 * or a table carries the value; computing writes nothing to the board; a malformed table costs only itself.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-test-"));
process.env.FOUNDATION_ADMIN_EMAILS = "boss@formindustries.com";

const { upsertUser } = await import("../src/auth.ts");
const { runTool } = await import("../src/tools.ts");
const { getBoard, closeBoards } = await import("../src/boards.ts");
const { sourceValue } = await import("../src/machineio.ts");
const { searchLocal } = await import("../src/search.ts");
const { tableValues, cellValue, boardWorkbook } = await import("../src/sheetvalues.ts");
const { boardMaps, appendSection, tableCellMap, tableCellsOf } = await import("@foundation/protocol");

after(() => closeBoards());

const ada = upsertUser("ada@formindustries.com", "Ada");

function grid(id: string) {
  const doc = getBoard(id).doc;
  if (boardMaps(doc).sections.size === 0) doc.transact(() => appendSection(doc, "Main"));
  return doc;
}
const as = (boardId: string) => ({ boardId, actor: ada.name, userId: ada.id, person: true });
type Table = { id: string; cells: Record<string, string>; values?: Record<string, string | number> };
const id = (v: unknown) => (v as { id: string }).id;

test("read_card gives a formula as typed and what it comes to: cells, columns by header, another table, a note, a port, a section", async () => {
  const doc = grid("g-values");
  const ctx = as("g-values");
  const parts = id(await runTool(ctx, "add_table", { name: "Parts", columns: ["Part", "Qty", "Unit cost"], rows: [["Bracket", 4, 2.5], ["Hinge", 10, 1.2], ["Screw", 2, 0.1]] }));
  await runTool(ctx, "add_note", { title: "Target", markdown: "25" });
  const feed = id(await runTool(ctx, "add_panel", { panel: "app", name: "Feed", ports: [{ name: "orders", dir: "out", type: "json" }] }));
  doc.transact(() => {
    const m = boardMaps(doc);
    const p = m.objects.get(feed) as unknown as { ports: Array<{ id: string }> } & Record<string, unknown>;
    m.objects.set(feed, { ...p, outputs: { [p.ports[0]!.id]: { lines: [{ qty: 10 }, { qty: 20 }] } } } as never);
  });
  const sum = id(
    await runTool(ctx, "add_table", {
      name: "Summary",
      columns: ["What", "Value"],
      rows: [
        ["On hand", "=SUM(Parts!Qty)"],
        ["Worth", "=SUMPRODUCT(Parts!Qty, Parts![Unit cost])"],
        ["Per part", "=ROUND(B3/B2, 2)"],
        ["Target", "=VALUE('Target'!text)"],
        ["On order", "=SUM(Feed!orders.lines.qty)"],
        ["Cards here", "=Main!cards"],
        ["Missing", "=Nowhere!B2"],
        ["Dearest", '=XLOOKUP(MAX(Parts![Unit cost]), Parts![Unit cost], Parts!Part)'],
        ["Tag", '=CONCAT("quok", "kaline")'],
      ],
    }),
  );
  const before = Y.encodeStateVector(doc);
  const got = (await runTool(ctx, "read_card", { id: sum })) as Table;
  assert.equal(got.cells["1,1"], "=SUM(Parts!Qty)", "what was typed is still there to edit");
  assert.deepEqual(got.values, { "1,1": 16, "1,2": 22.2, "1,3": 1.39, "1,4": 25, "1,5": 30, "1,6": 4, "1,7": "#REF", "1,8": "Bracket", "1,9": "quokkaline" });
  // a table without formulas says no values
  assert.equal(((await runTool(ctx, "read_card", { id: parts })) as Table).values, undefined);
  // computing is a read: nothing was written to the board, and the cell keeps its formula
  assert.deepEqual(Y.encodeStateVector(doc), before);
  assert.equal(tableCellsOf(doc, sum)["1,1"], "=SUM(Parts!Qty)");

  // the values follow the board: a quantity, the note, the port
  doc.transact(() => tableCellMap(doc, parts).set("1,1", "14"));
  await runTool(ctx, "update_card", { id: [...boardMaps(doc).objects.values()].find((o) => o.name === "Target")!.id, markdown: "40" });
  const after = tableValues(doc, sum);
  assert.equal(after["1,1"], 26);
  assert.equal(after["1,4"], 40);

  // search finds a table by what a formula comes to, and still by what was typed
  await new Promise((r) => setTimeout(r, 1100));
  assert.ok(searchLocal("quokkaline", "g-values").some((h) => JSON.stringify(h).includes(sum)), "found by its value");
  assert.ok(searchLocal("SUMPRODUCT", "g-values").some((h) => JSON.stringify(h).includes(sum)), "found by its formula");
});

test("a wire out of a cell or a table carries the value, not the formula", async () => {
  const doc = grid("g-wire");
  const ctx = as("g-wire");
  const t = id(await runTool(ctx, "add_table", { name: "Costs", columns: ["Item", "Cost"], rows: [["A", 3], ["B", 4.5], ["Total", "=SUM(B2:B3)"]] }));
  assert.equal(sourceValue(doc, { panel: t, port: "B4" }), "7.5");
  assert.equal(sourceValue(doc, { panel: t, port: "A2" }), "A", "a cell without a formula is as typed");
  assert.deepEqual(sourceValue(doc, { panel: t, port: "rows" }), [["Item", "Cost"], ["A", "3"], ["B", "4.5"], ["Total", "7.5"]]);
  assert.equal(cellValue(doc, t, 1, 3), 7.5);
});

test("the document is read as untrusted: a malformed table costs only its own values, a cycle is an error and not a hang", async () => {
  const doc = grid("g-bad");
  const ctx = as("g-bad");
  const good = id(await runTool(ctx, "add_table", { name: "Good", columns: ["N"], rows: [[1], [2], ["=SUM(A2:A3)"]] }));
  doc.transact(() => {
    const m = boardMaps(doc);
    m.objects.set("t-bad", { id: "t-bad", kind: "table", name: 7, cols: "many", rows: -4, sectionId: "nowhere" } as never);
    m.cells.set("t-bad", { "x,y": "=1+1", "0,0": 5, "-1,2": "=A1", "0,1": "=A2" } as never);
    m.objects.set("t-nocells", { id: "t-nocells", kind: "table", name: "Loop", cols: 2, rows: 2 } as never);
    const loop = tableCellMap(doc, "t-nocells");
    loop.set("0,0", "=B1");
    loop.set("1,0", "=A1");
  });
  assert.equal(tableValues(doc, good)["0,3"], 3);
  assert.deepEqual(tableValues(doc, "t-nocells"), { "0,0": "#CYCLE", "1,0": "#CYCLE" });
  assert.ok(boardWorkbook(doc), "the board still computes");
  assert.deepEqual(tableValues(doc, "no-such-table"), {});
});
