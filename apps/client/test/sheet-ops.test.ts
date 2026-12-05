/**
 * The full-size sheet's operations (sheets/sheetOps.ts): the clipboard's text, a formula copied or filled to
 * another cell, a selection's totals, and what a formula being typed is in the middle of.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bracketName, fillCells, fromTsv, pasteCells, quoteName, rangeA1, rangeOf, shiftRaw, statsOf, toTsv, typingAt } from "../src/sheets/sheetOps.ts";

test("ranges are named as a spreadsheet names them", () => {
  assert.equal(rangeA1(rangeOf({ c: 2, r: 4 }, { c: 0, r: 1 })), "A2:C5");
  assert.equal(rangeA1(rangeOf({ c: 27, r: 0 }, { c: 27, r: 0 })), "AB1");
});

test("the clipboard's text survives a round trip, tabs, quotes and line breaks included", () => {
  const rows = [["Part", "Qty"], ['a "quoted" word', "two\nlines"], ["tab\there", "=SUM(A1:A2)"], ["", ""]];
  assert.deepEqual(fromTsv(toTsv(rows)), rows);
  assert.deepEqual(fromTsv("a\tb\r\nc\td\r\n"), [["a", "b"], ["c", "d"]], "what Excel puts on the clipboard");
  assert.deepEqual(fromTsv("one"), [["one"]]);
});

test("a formula copied to another cell takes its cells with it and keeps its names", () => {
  assert.equal(shiftRaw("=A1+B2", 1, 2), "=B3+C4");
  assert.equal(shiftRaw("=SUM(A1:A3)*Parts!B2", 2, 0), "=SUM(C1:C3)*Parts!D2");
  assert.equal(shiftRaw("=SUM(Parts!Qty)+[Total]+Feed!orders.lines.qty", 3, 3), "=SUM(Parts!Qty)+[Total]+Feed!orders.lines.qty");
  assert.equal(shiftRaw("=A1", -1, 0), "=#REF!", "off the sheet's edge");
  assert.equal(shiftRaw("=SUM(", 1, 1), "=SUM(", "a formula that doesn't parse is copied as typed");
  assert.equal(shiftRaw("plain", 1, 1), "plain");
});

test("pasting: a block lands at the corner, one cell fills a selection, and nothing lands off the sheet", () => {
  const limit = { cols: 3, rows: 3 };
  // from elsewhere: as typed
  assert.deepEqual(pasteCells([["1", "2"], ["3", "4"]], rangeOf({ c: 1, r: 1 }, { c: 1, r: 1 }), null, limit), [
    { c: 1, r: 1, raw: "1" },
    { c: 2, r: 1, raw: "2" },
    { c: 1, r: 2, raw: "3" },
    { c: 2, r: 2, raw: "4" },
  ]);
  // from this sheet: formulas move by the distance; the third column falls off a three-column sheet
  assert.deepEqual(pasteCells([["=A1", "=B1", "=C1"]], rangeOf({ c: 1, r: 2 }, { c: 1, r: 2 }), { c: 0, r: 1 }, limit), [
    { c: 1, r: 2, raw: "=B2" },
    { c: 2, r: 2, raw: "=C2" },
  ]);
  // one cell over a selection fills it, each by its own distance
  assert.deepEqual(pasteCells([["=A1*2"]], rangeOf({ c: 1, r: 0 }, { c: 1, r: 2 }), { c: 1, r: 0 }, limit).map((x) => x.raw), ["=A1*2", "=A2*2", "=A3*2"]);
});

test("fill down and fill right repeat the first row or column, moving its references", () => {
  const raws: Record<string, string> = { "0,0": "=B1*2", "1,0": "5" };
  const at = (c: number, r: number) => raws[`${c},${r}`] ?? "";
  assert.deepEqual(fillCells(rangeOf({ c: 0, r: 0 }, { c: 1, r: 2 }), "down", at), [
    { c: 0, r: 1, raw: "=B2*2" },
    { c: 1, r: 1, raw: "5" },
    { c: 0, r: 2, raw: "=B3*2" },
    { c: 1, r: 2, raw: "5" },
  ]);
  assert.deepEqual(fillCells(rangeOf({ c: 0, r: 0 }, { c: 2, r: 0 }), "right", at).map((x) => x.raw), ["=C1*2", "=D1*2"]);
});

test("a selection's totals count only numbers as numbers", () => {
  assert.deepEqual(statsOf([1, 2, "x", null, 0.1, 0.2, ""]), { count: 5, numbers: 4, sum: 3.3, average: 0.825, min: 0.1, max: 2 });
  assert.deepEqual(statsOf(["a", null]), { count: 1, numbers: 0, sum: 0, average: null, min: null, max: null });
});

test("what a formula being typed is in the middle of", () => {
  assert.ok(typingAt("=SU").suggest.includes("SUM") && typingAt("=SU").suggest.every((n) => n.startsWith("SU")));
  assert.equal(typingAt("=SU").partial, "SU");
  assert.equal(typingAt("=SUMIF(A1:A9, ").inside?.name, "SUMIF");
  assert.equal(typingAt("=ROUND(SUM(A1:A3), ").inside?.name, "ROUND", "the innermost call still open");
  assert.equal(typingAt("=ROUND(SUM(A1").inside?.name, "SUM");
  assert.equal(typingAt("=1+").wantsRef, true);
  assert.equal(typingAt("=SUM(").wantsRef, true);
  assert.equal(typingAt("=A1").wantsRef, false);
  assert.deepEqual(typingAt('="SU').suggest, [], "not inside text");
  assert.deepEqual(typingAt("SU").suggest, [], "only in a formula");
  assert.equal(typingAt("=Parts!Qt").suggest.length, 0, "a name after ! is not a function");
});

test("names are written so the parser reads them back", () => {
  assert.equal(quoteName("Parts"), "Parts");
  assert.equal(quoteName("Meeting notes"), "'Meeting notes'");
  assert.equal(bracketName("Qty"), "Qty");
  assert.equal(bracketName("Unit cost"), "[Unit cost]");
  assert.equal(bracketName("Q1"), "[Q1]", "a header that reads as a cell goes in brackets");
});
