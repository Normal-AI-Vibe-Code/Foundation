/**
 * Every grid's tables, for the side menu's Tables (tableindex.ts): listed by grid and section path, kept as the
 * board changes, answered only for grids a person can see; listing writes nothing to a board, and keeps none of
 * a table's cells beyond its header row.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-test-"));
process.env.FOUNDATION_ADMIN_EMAILS = "boss@formindustries.com";

const { run, all } = await import("../src/db.ts");
const { upsertUser } = await import("../src/auth.ts");
const { runTool } = await import("../src/tools.ts");
const { getBoard, closeBoards } = await import("../src/boards.ts");
const { gridTablesFor } = await import("../src/notes.ts");
const { indexTables, backfillTableIndex } = await import("../src/tableindex.ts");
const { boardMaps, appendSection, tableCellMap } = await import("@foundation/protocol");

after(() => closeBoards());

const ada = upsertUser("ada@formindustries.com", "Ada");
const kai = upsertUser("kai@formindustries.com", "Kai");

function grid(id: string) {
  const doc = getBoard(id).doc;
  if (boardMaps(doc).sections.size === 0) doc.transact(() => appendSection(doc, "Main"));
  return doc;
}
const as = (who: { id: string; name: string }, boardId: string) => ({ boardId, actor: who.name, userId: who.id, person: true });

test("every grid's tables are listed by grid and section path, with their size, headers and formulas", async () => {
  const doc = grid("g-sheets");
  const top = [...boardMaps(doc).sections.values()][0];
  doc.transact(() => boardMaps(doc).sections.set("sec-inner", { id: "sec-inner", name: "Costs", c0: 0, r0: 0, c1: 0, r1: 0, parent: top.id }));
  const parts = (await runTool(as(ada, "g-sheets"), "add_table", { section: "Costs", name: "Parts", columns: ["Part", "Qty", "Unit cost"], rows: [["Bracket", 4, 2.5], ["Hinge", 10, 1.2]] })) as { id: string };
  const sum = (await runTool(as(ada, "g-sheets"), "add_table", {
    name: "Summary",
    columns: ["What", "Value"],
    rows: [["On hand", "=SUM(Parts!Qty)"], ["Worth", "=SUMPRODUCT(Parts!Qty, Parts![Unit cost])"], ["Note", "='Target'!text"]],
  })) as { id: string };
  indexTables("g-sheets", doc);
  const mine = gridTablesFor(ada)["g-sheets"];
  assert.ok(mine, "the grid is listed");
  const p = mine.find((t) => t.id === parts.id)!;
  assert.deepEqual([p.name, p.sectionPath, p.rows, p.headers, p.formulas, p.fed], ["Parts", `${top.name} › Costs`, 2, "Part · Qty · Unit cost", 0, false]);
  const s = mine.find((t) => t.id === sum.id)!;
  assert.equal(s.formulas, 3, "formulas are kept as typed, names and all, and counted");
  assert.equal(s.headers, "What · Value");
  // the index keeps the header row and counts: no other cell's words
  const kept = JSON.stringify(all("select * from table_index where board_id = ?", "g-sheets"));
  assert.ok(!/Bracket|Hinge|SUMPRODUCT/.test(kept));

  // a wire into its rows says it is fed; a removed table leaves the list
  const feed = (await runTool(as(ada, "g-sheets"), "add_panel", { panel: "app", name: "Feed", ports: [{ name: "out", dir: "out", type: "json" }] })) as { id: string };
  await runTool(as(ada, "g-sheets"), "connect", { from_panel: feed.id, from_port: "out", to_panel: parts.id, to_port: "rows" });
  await runTool(as(ada, "g-sheets"), "delete_card", { id: sum.id, confirm: true });
  indexTables("g-sheets", doc);
  const after = gridTablesFor(ada)["g-sheets"];
  assert.deepEqual(after.map((t) => [t.name, t.fed]), [["Parts", true]]);
});

test("Tables lists only grids a person can see, and listing writes nothing", async () => {
  const doc = grid("g-private");
  await runTool(as(ada, "g-private"), "add_table", { name: "Salaries", columns: ["Who", "Pay"], rows: [["Ada", 1]] });
  run("insert into board_members (board_id, user_id, role, source, added_at) values (?, ?, 'editor', 'test', ?)", "g-private", ada.id, Date.now());
  const before = Y.encodeStateVector(doc);
  indexTables("g-private", doc);
  assert.equal(gridTablesFor(ada)["g-private"]?.length, 1);
  assert.equal(gridTablesFor(kai)["g-private"], undefined, "a members-only grid Kai isn't on isn't there");
  assert.deepEqual(Y.encodeStateVector(doc), before, "listing writes nothing to the grid");
});

test("a board not open since the index began is read once from its stored updates", () => {
  const d = new Y.Doc();
  d.transact(() => {
    appendSection(d, "Old section");
    const sec = [...boardMaps(d).sections.values()][0];
    boardMaps(d).objects.set("tbl-old", { id: "tbl-old", kind: "table", sectionId: sec.id, name: "From before", x: 0, y: 0, float: false, bornAt: 1, cols: 2, rows: 4 });
    const cells = tableCellMap(d, "tbl-old");
    cells.set("0,0", "Item");
    cells.set("1,0", "Cost");
    cells.set("0,1", "Rivet");
    cells.set("1,2", "=B2*2");
  });
  run("insert into boards (id, name, created_at, updated_at) values (?, ?, ?, ?)", "g-old-sheets", "Old grid", 1, 1);
  run("insert into board_updates (board_id, update_blob, at) values (?, ?, ?)", "g-old-sheets", Y.encodeStateAsUpdate(d), 1);
  backfillTableIndex(() => false);
  const old = gridTablesFor(ada)["g-old-sheets"];
  assert.deepEqual(old?.map((t) => [t.name, t.sectionPath, t.headers, t.rows, t.formulas]), [["From before", "Old section", "Item · Cost", 2, 1]]);
});
