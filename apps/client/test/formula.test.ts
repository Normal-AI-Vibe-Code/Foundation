/**
 * The spreadsheet engine (engine/formula.ts, evaluate.ts, workbook.ts): formulas that read cells, ranges, other
 * tables, a column by its header, and cards and sections on the grid; what recomputes when; and the edges the
 * grid's wires are drawn from.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFormula, serializeAst, FUNCTIONS } from "../src/engine/formula.ts";
import { Workbook, type NameResolver } from "../src/engine/workbook.ts";

/** a workbook with a Parts table: Part, Qty, Unit cost, Status */
function parts() {
  const wb = new Workbook();
  wb.addTable("t1", "Parts", 4, 5);
  const rows = [
    ["Part", "Qty", "Unit cost", "Status"],
    ["Bracket", "4", "2.50", "done"],
    ["Hinge", "10", "1.20", "open"],
    ["Panel", "2", "40", "open"],
    ["Screw", "200", "0.03", "done"],
  ];
  rows.forEach((row, r) => row.forEach((raw, c) => wb.setCell("t1", c, r, raw)));
  wb.addTable("t2", "Summary", 3, 12);
  return wb;
}
const val = (wb: Workbook, t: string, c: number, r: number) => {
  const cell = wb.getCell(t, c, r);
  return cell?.error ?? cell?.value;
};
/** type a formula into Summary and read it back */
let at = 0;
const calc = (wb: Workbook, formula: string) => {
  const r = at++ % 12;
  wb.setCell("t2", 2, r, formula);
  return val(wb, "t2", 2, r);
};

test("cells, ranges and other tables, as before", () => {
  const wb = parts();
  assert.equal(calc(wb, "=Parts!B2+Parts!B3"), 14);
  assert.equal(calc(wb, "=SUM(Parts!B2:B5)"), 216);
  assert.equal(calc(wb, "=ROUND(AVERAGE(Parts!C2:C5), 2)"), 10.93);
  assert.equal(calc(wb, '=IF(Parts!B2>3, "many", "few")'), "many");
  assert.equal(calc(wb, "=1.5*2"), 3);
  assert.equal(calc(wb, "=Nowhere!A1"), "#REF");
  assert.equal(calc(wb, "=NOSUCH(1)"), "#NAME");
  assert.equal(calc(wb, "=1/0"), "#DIV/0");
});

test("a column by its header, from this table and from another", () => {
  const wb = parts();
  assert.equal(calc(wb, "=SUM(Parts!Qty)"), 216);
  assert.equal(calc(wb, "=SUMPRODUCT(Parts!Qty, Parts![Unit cost])"), 108);
  assert.equal(calc(wb, "=SUM(Parts![unit COST])"), 43.73, "headers match without regard to case");
  assert.equal(calc(wb, "=Parts!Qty"), "#VALUE", "a list outside a function says so");
  assert.equal(calc(wb, "=SUM(Parts!Weight)"), "#REF");
  // in its own table
  wb.addTable("t3", "Own", 3, 4);
  [["A", "B", "Total"], ["1", "2"], ["3", "4"]].forEach((row, r) => row.forEach((raw, c) => wb.setCell("t3", c, r, raw)));
  wb.setCell("t3", 2, 3, "=SUM([A])+SUM([B])");
  assert.equal(val(wb, "t3", 2, 3), 10);
});

test("a column read by name follows its rows, its header and its table's size", () => {
  const wb = parts();
  wb.setCell("t2", 0, 0, "=SUM(Parts!Qty)");
  assert.equal(val(wb, "t2", 0, 0), 216);
  wb.setCell("t1", 1, 2, "20"); // a row's value
  assert.equal(val(wb, "t2", 0, 0), 226);
  wb.setCell("t1", 1, 0, "Count"); // the header goes: the name means nothing now
  assert.equal(val(wb, "t2", 0, 0), "#REF");
  wb.setCell("t1", 2, 0, "Qty"); // another column takes the name
  assert.equal(val(wb, "t2", 0, 0), 43.73);
  wb.setCell("t1", 2, 0, "Unit cost");
  wb.setCell("t1", 1, 0, "Qty");
  wb.resize("t1", 4, 6); // a row added below is in the column
  wb.setCell("t1", 1, 5, "4");
  assert.equal(val(wb, "t2", 0, 0), 230);
});

test("a formula typed before its table exists finds it when it arrives", () => {
  const wb = new Workbook();
  wb.addTable("a", "Summary", 2, 2);
  wb.setCell("a", 0, 0, "=SUM(Later!A1:A2)+COUNT(Later!N)");
  assert.equal(val(wb, "a", 0, 0), "#REF");
  wb.addTable("b", "Later", 1, 3);
  wb.setCell("b", 0, 0, "N");
  wb.setCell("b", 0, 1, "5");
  assert.equal(val(wb, "a", 0, 0), 6); // N (not a number) + 5, and one number under N
});

test("conditions, lookups, text and dates", () => {
  const wb = parts();
  assert.equal(calc(wb, '=COUNTIF(Parts!Status, "open")'), 2);
  assert.equal(calc(wb, '=COUNTIF(Parts!Qty, ">=10")'), 2);
  assert.equal(calc(wb, '=COUNTIF(Parts!Part, "*e*")'), 4);
  assert.equal(calc(wb, '=SUMIF(Parts!Status, "open", Parts!Qty)'), 12);
  assert.equal(calc(wb, '=SUMIF(Parts!Status, "<>open", Parts!Qty)'), 204);
  assert.equal(calc(wb, '=AVERAGEIF(Parts!D2:D5, "done", Parts!B2:B5)'), 102);
  assert.equal(calc(wb, '=VLOOKUP("hinge", Parts!A2:D5, 3)'), 1.2);
  assert.equal(calc(wb, '=XLOOKUP("Panel", Parts!Part, Parts![Unit cost])'), 40);
  assert.equal(calc(wb, '=XLOOKUP("Nut", Parts!Part, Parts!Qty, "none")'), "none");
  assert.equal(calc(wb, '=VLOOKUP("Nut", Parts!A2:D5, 2)'), "#N/A");
  assert.equal(calc(wb, '=IFERROR(VLOOKUP("Nut", Parts!A2:D5, 2), 0)'), 0);
  assert.equal(calc(wb, '=INDEX(Parts!A2:D5, MATCH("Screw", Parts!Part), 2)'), 200);
  assert.equal(calc(wb, '=AND(Parts!B2>1, OR(Parts!B3=10, FALSE), NOT(Parts!B4>5))'), "TRUE");
  assert.equal(calc(wb, "=MEDIAN(Parts!Qty)"), 7);
  assert.equal(calc(wb, "=COUNTUNIQUE(Parts!Status)"), 2);
  assert.equal(calc(wb, '=JOIN(", ", Parts!Part)'), "Bracket, Hinge, Panel, Screw");
  assert.equal(calc(wb, '=UPPER(LEFT(Parts!A2, 3)) & "-" & LEN(Parts!A2)'), "BRA-7");
  assert.equal(calc(wb, '=SUBSTITUTE(TRIM("  a   b "), " ", "_")'), "a_b");
  assert.equal(calc(wb, "=TEXT(1234.5, 2)"), "1,234.50");
  assert.equal(calc(wb, "=MOD(-1, 3)"), 2);
  assert.equal(calc(wb, '=DAYS("2026-12-25", "2026-12-03")'), 22);
  assert.equal(calc(wb, '=EDATE(DATE(2026, 11, 30), 1)'), "2026-12-30");
  assert.equal(calc(wb, '=YEAR("2026-12-03")*100+MONTH("2026-12-03")'), 202612);
  assert.match(String(calc(wb, "=TODAY()")), /^\d{4}-\d{2}-\d{2}$/);
  // every listed function says what it takes
  for (const [name, f] of Object.entries(FUNCTIONS)) assert.ok(f.about && typeof f.fn === "function", name);
});

test("a formula's text survives a round trip", () => {
  for (const src of [
    "SUM(Parts!Qty)",
    "SUM(Parts![Unit cost])",
    "[Qty]*2",
    "'Meeting notes'!text",
    "BomForm!out.lines.qty",
    "SUM(BomForm!out.lines.0.qty)",
    "'My Table'!A1:B2",
    "Card![a1].total",
  ])
    assert.equal(serializeAst(parseFormula(src)), src);
  // a port named like a cell needs a path or brackets to be a name
  assert.equal(parseFormula("Card!a1.total").kind, "name");
  assert.equal(parseFormula("Card!a1").kind, "ref");
});

/** a grid beside the tables: a note, a connector with a list on its port, a section */
function grid(): { resolver: NameResolver; set(id: string, v: unknown): void; rename(id: string, name: string): void } {
  const things: Record<string, { name: string; fields: Record<string, unknown> }> = {
    n1: { name: "Meeting notes", fields: { text: "Ship Friday" } },
    c1: {
      name: "BomForm",
      fields: { out: { total: 3, lines: [{ part: "Bracket", qty: 4 }, { part: "Hinge", qty: 10 }, { part: "Panel", qty: 2 }] }, status: "running" },
    },
    s1: { name: "Apps", fields: { cards: 6, tables: 2 } },
  };
  const walk = (v: unknown, path: string[]): unknown => {
    if (!path.length) return v;
    if (Array.isArray(v)) return /^\d+$/.test(path[0]) ? walk(v[+path[0]], path.slice(1)) : v.map((x) => walk(x, path));
    if (v && typeof v === "object") return walk((v as Record<string, unknown>)[path[0]], path.slice(1));
    return undefined;
  };
  const cell = (v: unknown) => (v === null || ["number", "string", "boolean"].includes(typeof v) ? (v as string | number | boolean | null) : JSON.stringify(v));
  return {
    resolver: {
      lookup: (name) => {
        const id = Object.keys(things).find((k) => things[k].name.toLowerCase() === name.trim().toLowerCase());
        return id ? { id } : null;
      },
      value: (id, path) => {
        const v = walk(things[id]?.fields, path);
        if (v === undefined) return undefined;
        return Array.isArray(v) ? v.map(cell) : cell(v);
      },
    },
    set: (id, v) => Object.assign(things[id].fields, v),
    rename: (id, name) => (things[id].name = name),
  };
}

test("a formula reads a note, a card's port and a section, and follows them", () => {
  const wb = parts();
  const g = grid();
  wb.setResolver(g.resolver);
  wb.setCell("t2", 0, 0, "=SUM(BomForm!out.lines.qty)");
  wb.setCell("t2", 0, 1, "='Meeting notes'!text & \" · \" & BomForm!status");
  wb.setCell("t2", 0, 2, "=Apps!cards - Apps!tables");
  wb.setCell("t2", 0, 3, "=BomForm!out.lines.1.part");
  wb.setCell("t2", 0, 4, "=BomForm!nothing");
  wb.setCell("t2", 0, 5, "=COUNT(BomForm!out.lines.qty) = BomForm!out.total");
  assert.equal(val(wb, "t2", 0, 0), 16);
  assert.equal(val(wb, "t2", 0, 1), "Ship Friday · running");
  assert.equal(val(wb, "t2", 0, 2), 4);
  assert.equal(val(wb, "t2", 0, 3), "Hinge");
  assert.equal(val(wb, "t2", 0, 4), "#REF");
  assert.equal(val(wb, "t2", 0, 5), "TRUE");
  assert.ok(wb.readsOutside());

  // the edges the grid draws: each thing read, into the table that reads it, once
  assert.deepEqual(
    wb.objectDependencies().map((e) => `${e.source}>${e.dependent}`).sort(),
    ["c1>t2", "n1>t2", "s1>t2"],
  );
  assert.deepEqual(wb.precedents("t2", 0, 0), [{ kind: "object", id: "c1", path: ["out", "lines", "qty"] }]);

  // the port's value changes: told, the formulas follow, and their table's listeners hear which cells
  const heard: string[] = [];
  wb.subscribe("t2", (changed) => heard.push(...changed));
  g.set("c1", { out: { total: 1, lines: [{ part: "Bracket", qty: 7 }] } });
  wb.externalChanged();
  assert.equal(val(wb, "t2", 0, 0), 7);
  assert.equal(val(wb, "t2", 0, 3), "#REF");
  assert.ok(heard.includes("0,0"));

  // a card renamed away: the name means nothing, and comes back with the name
  g.rename("n1", "Old notes");
  wb.externalChanged();
  assert.equal(val(wb, "t2", 0, 1), "#REF");
  g.rename("n1", "Meeting notes");
  wb.externalChanged();
  assert.equal(val(wb, "t2", 0, 1), "Ship Friday · running");
});

test("a table's name wins over a card's, and tables' edges still say who reads whom", () => {
  const wb = parts();
  const g = grid();
  g.rename("n1", "Parts"); // a note called Parts beside the table Parts
  wb.setResolver(g.resolver);
  wb.setCell("t2", 0, 0, "=SUM(Parts!Qty)");
  assert.equal(val(wb, "t2", 0, 0), 216);
  assert.deepEqual(wb.tableDependencies(), [{ source: "t1", dependent: "t2" }]);
  assert.deepEqual(wb.objectDependencies(), []);
  assert.deepEqual(wb.precedents("t2", 0, 0), [{ kind: "cells", tableId: "t1", c0: 1, r0: 1, c1: 1, r1: 4 }]);
});

test("rows inserted and deleted keep a formula's names, and a cycle through a column is caught", () => {
  const wb = parts();
  wb.setCell("t2", 0, 0, "=SUM(Parts!Qty)+Parts!B2");
  wb.insertRows("t1", 1, 1);
  assert.equal(wb.getCell("t2", 0, 0)?.raw, "=SUM(Parts!Qty)+Parts!B3");
  assert.equal(val(wb, "t2", 0, 0), 220);
  wb.deleteRows("t1", 1, 1);
  assert.equal(val(wb, "t2", 0, 0), 220);
  wb.setCell("t1", 1, 4, "=SUM([Qty])"); // a total inside its own column
  assert.equal(val(wb, "t1", 1, 4), "#CYCLE");
});
